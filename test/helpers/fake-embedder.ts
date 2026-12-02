import { createHash } from 'node:crypto';
import type { EmbeddingProvider } from '../../src/shared/llm/embeddings.js';
import { EMBEDDING_DIMENSIONS } from '../../src/shared/db/schema.js';

/**
 * Deterministic stand-in for a real embedding model, so tests use no API quota.
 * Each word is hashed into one of the vector's dimensions ("feature hashing"), so texts
 * that share words get similar vectors: good enough to test retrieval ranking.
 */
export class FakeEmbedder implements EmbeddingProvider {
  readonly model = 'fake-embedding-model';
  readonly dimensions = EMBEDDING_DIMENSIONS;
  readonly calls: string[][] = [];
  /** Set to make the next embed() calls throw. */
  failWith: Error | undefined;

  async embed(texts: string[]): Promise<number[][]> {
    this.calls.push(texts);
    if (this.failWith) throw this.failWith;
    return texts.map((text) => embedText(text, this.dimensions));
  }
}

export function embedText(text: string, dimensions = EMBEDDING_DIMENSIONS): number[] {
  const vector = new Array<number>(dimensions).fill(0);
  const words = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  for (const word of words) {
    const bucket = createHash('md5').update(word).digest().readUInt32BE(0) % dimensions;
    vector[bucket]! += 1;
  }
  const norm = Math.sqrt(vector.reduce((sum, v) => sum + v * v, 0)) || 1;
  return vector.map((v) => v / norm);
}
