import type { Redis } from 'ioredis';
import { logger } from '../logger/logger.js';
import { sha256Hex } from '../utils/crypto.js';
import type { EmbeddingProvider } from './embeddings.js';

export interface VectorCache {
  getMany(keys: string[]): Promise<(number[] | null)[]>;
  setMany(entries: { key: string; vector: number[] }[], ttlSeconds: number): Promise<void>;
}

export function redisVectorCache(redis: Redis): VectorCache {
  return {
    async getMany(keys) {
      if (keys.length === 0) return [];
      const values = await redis.mget(...keys);
      return values.map((value) => (value ? (JSON.parse(value) as number[]) : null));
    },
    async setMany(entries, ttlSeconds) {
      if (entries.length === 0) return;
      const pipeline = redis.pipeline();
      for (const { key, vector } of entries) {
        pipeline.set(key, JSON.stringify(vector), 'EX', ttlSeconds);
      }
      await pipeline.exec();
    },
  };
}

/**
 * Wraps an embedding provider with a cache. Customers ask the same questions over and
 * over ("where is my order?"), and each embedding call costs latency and free-tier quota.
 *
 * The key includes the model and dimensions, so changing the model never serves stale
 * vectors. The cache "fails open": if Redis is down we just call the provider.
 */
export class CachedEmbeddingProvider implements EmbeddingProvider {
  readonly model: string;
  readonly dimensions: number;

  constructor(
    private readonly inner: EmbeddingProvider,
    private readonly cache: VectorCache,
    private readonly ttlSeconds: number,
  ) {
    this.model = inner.model;
    this.dimensions = inner.dimensions;
  }

  cacheKey(text: string): string {
    // Whitespace differences don't change meaning, so they shouldn't miss the cache.
    const normalized = text.trim().replace(/\s+/g, ' ');
    return `emb:v1:${this.model}:${this.dimensions}:${sha256Hex(normalized)}`;
  }

  async embed(texts: string[]): Promise<number[][]> {
    const keys = texts.map((text) => this.cacheKey(text));
    const cached = await this.cache.getMany(keys).catch((err: unknown) => {
      logger.warn({ err }, 'embedding cache read failed, continuing without cache');
      return keys.map(() => null);
    });

    const missing = texts.flatMap((text, i) => (cached[i] ? [] : [{ i, text }]));
    if (missing.length > 0) {
      const fresh = await this.inner.embed(missing.map((m) => m.text));
      missing.forEach((m, j) => (cached[m.i] = fresh[j]!));
      await this.cache
        .setMany(
          missing.map((m, j) => ({ key: keys[m.i]!, vector: fresh[j]! })),
          this.ttlSeconds,
        )
        .catch((err: unknown) => logger.warn({ err }, 'embedding cache write failed'));
    }
    return cached as number[][];
  }
}
