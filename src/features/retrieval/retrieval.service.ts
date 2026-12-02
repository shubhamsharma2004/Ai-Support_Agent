import { env } from '../../config/env.js';
import { getQueryEmbedder } from '../../shared/llm/providers.js';
import { retrievalRepository as repo } from './retrieval.repository.js';
import type { RetrievalResult, SearchOptions } from './retrieval.types.js';

export const retrievalService = {
  /**
   * Semantic search over the org's knowledge bases:
   * embed the query (cached) -> nearest chunks within the org -> drop anything below the
   * similarity threshold. An empty result is a real answer ("found: false"): the agent is
   * told there is no relevant information instead of being handed weak matches it might
   * build a made-up answer on.
   */
  async search(orgId: string, query: string, options: SearchOptions = {}): Promise<RetrievalResult> {
    const [embedding] = await getQueryEmbedder().embed([query]);
    if (!embedding) throw new Error('Embedding provider returned no vector for the query');

    const chunks = await repo.searchChunks({
      orgId,
      embedding,
      knowledgeBaseIds: options.knowledgeBaseIds,
      limit: options.topK ?? env.RETRIEVAL_TOP_K,
      minScore: options.minScore ?? env.RETRIEVAL_MIN_SCORE,
    });
    return { found: chunks.length > 0, chunks };
  },
};
