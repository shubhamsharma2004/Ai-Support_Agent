import OpenAI from 'openai';
import { env, type Env } from '../../config/env.js';
import { logger } from '../logger/logger.js';
import { withRetry } from '../utils/retry.js';
import { isRetryableLlmError, retryAfterMs } from './errors.js';

/**
 * Anything that turns texts into vectors. Ingestion and retrieval depend only on this
 * interface, so switching from Gemini to a local Ollama model is a config change.
 */
export interface EmbeddingProvider {
  readonly model: string;
  readonly dimensions: number;
  /** Returns one vector per input text, in the same order. */
  embed(texts: string[]): Promise<number[][]>;
}

export interface OpenAICompatibleEmbeddingOptions {
  client: OpenAI;
  model: string;
  dimensions: number;
  batchSize: number;
  /**
   * Whether to send the `dimensions` parameter. Gemini's embedding model can shorten its
   * vectors to the size we ask for; Ollama's nomic-embed-text is natively 768 and
   * doesn't support the parameter.
   */
  sendDimensions: boolean;
}

export class OpenAICompatibleEmbeddingProvider implements EmbeddingProvider {
  readonly model: string;
  readonly dimensions: number;

  constructor(private readonly options: OpenAICompatibleEmbeddingOptions) {
    this.model = options.model;
    this.dimensions = options.dimensions;
  }

  async embed(texts: string[]): Promise<number[][]> {
    const vectors: number[][] = [];
    // Batches run one after another, not in parallel: free tiers limit requests per
    // minute, and parallel bursts would just turn into 429s.
    for (let start = 0; start < texts.length; start += this.options.batchSize) {
      const batch = texts.slice(start, start + this.options.batchSize);
      vectors.push(...(await this.embedBatch(batch)));
    }
    return vectors;
  }

  private async embedBatch(batch: string[]): Promise<number[][]> {
    const response = await withRetry(
      () =>
        this.options.client.embeddings.create({
          model: this.model,
          input: batch,
          encoding_format: 'float',
          ...(this.options.sendDimensions ? { dimensions: this.dimensions } : {}),
        }),
      {
        retries: 3,
        baseDelayMs: 1_000,
        maxDelayMs: 20_000,
        shouldRetry: isRetryableLlmError,
        delayFromError: retryAfterMs,
        onRetry: ({ attempt, delayMs }) =>
          logger.warn({ attempt, delayMs, model: this.model }, 'embedding request failed, retrying'),
      },
    );

    // Sort by index instead of trusting the response order.
    const data = [...response.data].sort((a, b) => a.index - b.index);
    if (data.length !== batch.length) {
      throw new Error(`Embedding provider returned ${data.length} vectors for ${batch.length} inputs`);
    }
    return data.map((item) => {
      if (item.embedding.length !== this.dimensions) {
        // A wrong size would only fail later at insert time with a confusing pgvector error.
        throw new Error(
          `Embedding model "${this.model}" returned ${item.embedding.length} dimensions, expected ${this.dimensions}. Check EMBEDDING_MODEL and EMBEDDING_DIM.`,
        );
      }
      return item.embedding;
    });
  }
}

export function createEmbeddingProvider(config: Env = env): EmbeddingProvider {
  const isOllama = config.EMBEDDING_PROVIDER === 'ollama';
  const client = new OpenAI({
    baseURL: config.EMBEDDING_BASE_URL,
    // Gemini embeddings can reuse the chat key; Ollama ignores the key but the SDK needs one.
    apiKey: config.EMBEDDING_API_KEY ?? (isOllama ? 'ollama' : config.LLM_API_KEY),
    // Retries are handled by withRetry above, so they are visible and logged in one place.
    maxRetries: 0,
    timeout: 30_000,
  });
  return new OpenAICompatibleEmbeddingProvider({
    client,
    model: config.EMBEDDING_MODEL,
    dimensions: config.EMBEDDING_DIM,
    batchSize: config.EMBEDDING_BATCH_SIZE,
    sendDimensions: !isOllama,
  });
}
