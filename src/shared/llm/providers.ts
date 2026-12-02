import { env } from '../../config/env.js';
import { redis } from '../redis/redis.js';
import { CachedEmbeddingProvider, redisVectorCache } from './cached-embeddings.js';
import { createLlmClient, type LlmClient } from './chat.js';
import { createEmbeddingProvider, type EmbeddingProvider } from './embeddings.js';

// Process-wide instances, created on first use so importing a module never builds API
// clients (and tests can replace this whole module with fakes via vi.mock).

let llmClient: LlmClient | undefined;
let queryEmbedder: EmbeddingProvider | undefined;

export function getLlmClient(): LlmClient {
  llmClient ??= createLlmClient();
  return llmClient;
}

/** Embedder for search queries, with a Redis cache in front (documents are embedded uncached in the worker). */
export function getQueryEmbedder(): EmbeddingProvider {
  queryEmbedder ??= new CachedEmbeddingProvider(
    createEmbeddingProvider(),
    redisVectorCache(redis),
    env.EMBEDDING_CACHE_TTL_SECONDS,
  );
  return queryEmbedder;
}
