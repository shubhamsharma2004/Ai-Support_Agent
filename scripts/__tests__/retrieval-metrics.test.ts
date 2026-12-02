import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { evaluateCase, summarize, type EvalCase } from '../eval/retrieval-metrics.js';

const results = [
  { documentName: 'faq.txt', score: 0.81 },
  { documentName: 'refund-policy.txt', score: 0.74 },
  { documentName: 'shipping-policy.txt', score: 0.52 },
];

describe('retrieval evaluation metrics', () => {
  it('finds the rank of the expected document above the threshold', () => {
    const outcome = evaluateCase(
      { question: 'q', expectedDocument: 'refund-policy.txt' },
      results,
      0.6,
    );
    expect(outcome).toMatchObject({ rank: 2, passed: true, topDocument: 'faq.txt', topScore: 0.81 });
  });

  it('fails an answerable question whose document is below the threshold', () => {
    const outcome = evaluateCase({ question: 'q', expectedDocument: 'shipping-policy.txt' }, results, 0.6);
    expect(outcome).toMatchObject({ rank: null, passed: false });
  });

  it('passes an unanswerable question only when nothing clears the threshold', () => {
    const noAnswer: EvalCase = { question: 'capital of France?', expectedDocument: null };
    expect(evaluateCase(noAnswer, results, 0.9).passed).toBe(true);
    expect(evaluateCase(noAnswer, results, 0.6).passed).toBe(false);
  });

  it('summarizes hit rate, MRR and rejection rate', () => {
    const outcomes = [
      evaluateCase({ question: 'a', expectedDocument: 'faq.txt' }, results, 0.6), // rank 1
      evaluateCase({ question: 'b', expectedDocument: 'refund-policy.txt' }, results, 0.6), // rank 2
      evaluateCase({ question: 'c', expectedDocument: 'warranty.pdf' }, results, 0.6), // miss
      evaluateCase({ question: 'd', expectedDocument: null }, [], 0.6), // rejected
    ];
    expect(summarize(outcomes)).toEqual({
      answerable: 3,
      hitRate: 2 / 3,
      mrr: (1 + 0.5 + 0) / 3,
      unanswerable: 1,
      rejectionRate: 1,
    });
  });

  it('only references sample documents that exist', async () => {
    const cases = JSON.parse(
      await readFile(new URL('../eval/retrieval-cases.json', import.meta.url), 'utf8'),
    ) as Record<string, EvalCase[]>;
    for (const [slug, orgCases] of Object.entries(cases)) {
      for (const { expectedDocument } of orgCases) {
        if (!expectedDocument) continue;
        await expect(
          readFile(new URL(`../../sample-data/${slug}/${expectedDocument}`, import.meta.url)),
        ).resolves.toBeInstanceOf(Buffer);
      }
    }
  });
});
