// Pure scoring functions for the retrieval evaluation (kept separate so they can be unit tested).

export interface EvalCase {
  question: string;
  /** The document that should answer it, or null when the knowledge base has no answer. */
  expectedDocument: string | null;
}

export interface ScoredResult {
  documentName: string;
  score: number;
}

export interface CaseOutcome {
  question: string;
  expectedDocument: string | null;
  /** 1-based rank of the first result from the expected document among results above the threshold. */
  rank: number | null;
  topDocument: string | null;
  topScore: number | null;
  passed: boolean;
}

/**
 * Judges one question. `results` are ALL top-k results (searched with threshold 0), so the
 * same run can be re-scored for any threshold.
 * - Answerable question: passes when the expected document is among the results above the threshold.
 * - Unanswerable question: passes when nothing at all clears the threshold.
 */
export function evaluateCase(evalCase: EvalCase, results: ScoredResult[], threshold: number): CaseOutcome {
  const kept = results.filter((r) => r.score >= threshold);
  const index = evalCase.expectedDocument
    ? kept.findIndex((r) => r.documentName === evalCase.expectedDocument)
    : -1;
  const rank = index >= 0 ? index + 1 : null;
  return {
    question: evalCase.question,
    expectedDocument: evalCase.expectedDocument,
    rank,
    topDocument: results[0]?.documentName ?? null,
    topScore: results[0]?.score ?? null,
    passed: evalCase.expectedDocument ? rank !== null : kept.length === 0,
  };
}

export interface EvalSummary {
  answerable: number;
  /** Share of answerable questions whose document was retrieved (hit rate @ k). */
  hitRate: number;
  /** Mean reciprocal rank: 1 = always ranked first, 0.5 = on average second. */
  mrr: number;
  unanswerable: number;
  /** Share of unanswerable questions correctly returning nothing. */
  rejectionRate: number;
}

export function summarize(outcomes: CaseOutcome[]): EvalSummary {
  const answerable = outcomes.filter((o) => o.expectedDocument !== null);
  const unanswerable = outcomes.filter((o) => o.expectedDocument === null);
  const ratio = (n: number, d: number) => (d === 0 ? 0 : n / d);
  return {
    answerable: answerable.length,
    hitRate: ratio(answerable.filter((o) => o.passed).length, answerable.length),
    mrr: ratio(
      answerable.reduce((sum, o) => sum + (o.rank ? 1 / o.rank : 0), 0),
      answerable.length,
    ),
    unanswerable: unanswerable.length,
    rejectionRate: ratio(unanswerable.filter((o) => o.passed).length, unanswerable.length),
  };
}
