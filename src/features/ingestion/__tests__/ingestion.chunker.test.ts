import { describe, expect, it } from 'vitest';
import { chunkText, estimateTokens } from '../ingestion.chunker.js';

const options = { maxTokens: 100, overlapTokens: 25 };

// 60 distinct sentences of ~20 tokens each, so they need several 100-token chunks.
const sentences = Array.from(
  { length: 60 },
  (_, i) => `Sentence number ${i} explains policy detail ${i} in a few extra words.`,
);
const longText = sentences.join(' ');

describe('chunkText', () => {
  it('returns no chunks for empty text', () => {
    expect(chunkText('', options)).toEqual([]);
    expect(chunkText('   \n\n  ', options)).toEqual([]);
  });

  it('keeps short text as a single chunk', () => {
    const chunks = chunkText('Refunds take 5 days. Shipping is free.', options);
    expect(chunks).toEqual([
      { chunkIndex: 0, content: 'Refunds take 5 days. Shipping is free.', tokenCount: 10 },
    ]);
  });

  it('never exceeds the token limit and numbers chunks in order', () => {
    const chunks = chunkText(longText, options);
    expect(chunks.length).toBeGreaterThan(5);
    chunks.forEach((chunk, i) => {
      expect(chunk.chunkIndex).toBe(i);
      expect(chunk.tokenCount).toBeLessThanOrEqual(options.maxTokens);
      expect(chunk.tokenCount).toBe(estimateTokens(chunk.content));
    });
  });

  it('cuts only between sentences', () => {
    for (const chunk of chunkText(longText, options)) {
      expect(chunk.content).toMatch(/^Sentence number \d+/);
      expect(chunk.content).toMatch(/words\.$/);
    }
  });

  it('repeats the end of each chunk at the start of the next (overlap)', () => {
    const chunks = chunkText(longText, options);
    for (let i = 1; i < chunks.length; i++) {
      const previousLastSentence = chunks[i - 1]!.content.match(/Sentence number \d+[^.]*\.$/)![0];
      expect(chunks[i]!.content.startsWith(previousLastSentence)).toBe(true);
    }
  });

  it('loses no text', () => {
    const allContent = chunkText(longText, options)
      .map((c) => c.content)
      .join(' ');
    for (const sentence of sentences) expect(allContent).toContain(sentence);
  });

  it('splits a single oversized sentence at word boundaries', () => {
    const giant = Array.from({ length: 300 }, (_, i) => `word${i}`).join(' ');
    const chunks = chunkText(giant, options);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) expect(chunk.tokenCount).toBeLessThanOrEqual(options.maxTokens);
    expect(chunks.at(-1)!.content.endsWith('word299')).toBe(true);
  });

  it('keeps paragraph breaks inside a chunk', () => {
    const [chunk] = chunkText('Refund window\nYou have 30 days to return items.', options);
    expect(chunk!.content).toBe('Refund window\nYou have 30 days to return items.');
  });

  it('rejects an overlap that is not smaller than the chunk size', () => {
    expect(() => chunkText('text', { maxTokens: 100, overlapTokens: 100 })).toThrow();
  });
});
