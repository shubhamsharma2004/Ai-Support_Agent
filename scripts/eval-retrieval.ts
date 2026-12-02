import { readFile } from 'node:fs/promises';
import { eq } from 'drizzle-orm';
import { env } from '../src/config/env.js';
import { retrievalService } from '../src/features/retrieval/retrieval.service.js';
import { closeDb, db } from '../src/shared/db/client.js';
import { organizations } from '../src/shared/db/schema.js';
import { closeRedis } from '../src/shared/redis/redis.js';
import { evaluateCase, summarize, type CaseOutcome, type EvalCase } from './eval/retrieval-metrics.js';

// Usage: npm run eval:retrieval [threshold]
// Needs the seeded demo orgs with their sample documents ingested (db:seed + worker), and a
// real embedding model. Each question is searched once with threshold 0; the results are
// then scored at the given threshold (default RETRIEVAL_MIN_SCORE) to help tune it.

const threshold = process.argv[2] ? Number(process.argv[2]) : env.RETRIEVAL_MIN_SCORE;
const cases = JSON.parse(
  await readFile(new URL('./eval/retrieval-cases.json', import.meta.url), 'utf8'),
) as Record<string, EvalCase[]>;

const pct = (n: number) => `${(n * 100).toFixed(0)}%`;
const all: CaseOutcome[] = [];

try {
  for (const [slug, orgCases] of Object.entries(cases)) {
    const [org] = await db.select().from(organizations).where(eq(organizations.slug, slug));
    if (!org) {
      console.warn(`Skipping ${slug}: organization not found (run npm run db:seed first)`);
      continue;
    }

    console.log(`\n${org.name}`);
    for (const evalCase of orgCases) {
      const { chunks } = await retrievalService.search(org.id, evalCase.question, { minScore: 0 });
      const outcome = evaluateCase(evalCase, chunks, threshold);
      all.push(outcome);
      const score = outcome.topScore === null ? '  -  ' : outcome.topScore.toFixed(3);
      const expected = evalCase.expectedDocument ?? '(no answer)';
      console.log(
        `  ${outcome.passed ? 'PASS' : 'FAIL'}  top=${score} ${String(outcome.topDocument).padEnd(22)} expected=${expected.padEnd(22)} ${evalCase.question}`,
      );
    }
  }

  const summary = summarize(all);
  console.log(`\nThreshold ${threshold}, top-k ${env.RETRIEVAL_TOP_K}`);
  console.log(`  Answerable questions:   ${summary.answerable}, hit rate ${pct(summary.hitRate)}, MRR ${summary.mrr.toFixed(2)}`);
  console.log(`  Unanswerable questions: ${summary.unanswerable}, correctly rejected ${pct(summary.rejectionRate)}`);
  console.log('\nRaise the threshold if unanswerable questions get through; lower it if answerable ones are missed.');
} catch (err) {
  console.error('Evaluation failed:', err);
  process.exitCode = 1;
} finally {
  await Promise.allSettled([closeDb(), closeRedis()]);
}
