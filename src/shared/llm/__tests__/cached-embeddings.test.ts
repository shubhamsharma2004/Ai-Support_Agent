import { describe, expect, it } from 'vitest';
import { FakeEmbedder } from '../../../../test/helpers/fake-embedder.js';
import { CachedEmbeddingProvider, type VectorCache } from '../cached-embeddings.js';

class MemoryVectorCache implements VectorCache {
  readonly store = new Map<string, number[]>();
  down = false;

  async getMany(keys: string[]) {
    if (this.down) throw new Error('redis down');
    return keys.map((k) => this.store.get(k) ?? null);
  }

  async setMany(entries: { key: string; vector: number[] }[]) {
    if (this.down) throw new Error('redis down');
    for (const { key, vector } of entries) this.store.set(key, vector);
  }
}

describe('CachedEmbeddingProvider', () => {
  it('embeds each text only once and serves repeats from the cache', async () => {
    const inner = new FakeEmbedder();
    const cached = new CachedEmbeddingProvider(inner, new MemoryVectorCache(), 60);

    const first = await cached.embed(['where is my order', 'refund policy']);
    const second = await cached.embed(['refund policy', '  where   is my order ', 'new question']);

    expect(second[0]).toEqual(first[1]);
    expect(second[1]).toEqual(first[0]); // whitespace-only differences hit the cache
    // The second call only sent the one text that wasn't cached yet.
    expect(inner.calls).toEqual([['where is my order', 'refund policy'], ['new question']]);
  });

  it('keys include the model so a model change never returns stale vectors', () => {
    const cached = new CachedEmbeddingProvider(new FakeEmbedder(), new MemoryVectorCache(), 60);
    expect(cached.cacheKey('hello')).toMatch(/^emb:v1:fake-embedding-model:768:[0-9a-f]{64}$/);
  });

  it('keeps working when the cache is down', async () => {
    const cache = new MemoryVectorCache();
    cache.down = true;
    const inner = new FakeEmbedder();
    const cached = new CachedEmbeddingProvider(inner, cache, 60);

    await expect(cached.embed(['hello'])).resolves.toHaveLength(1);
    expect(inner.calls).toHaveLength(1);
  });
});
