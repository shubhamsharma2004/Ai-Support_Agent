export interface TextChunk {
  chunkIndex: number;
  content: string;
  tokenCount: number;
}

export interface ChunkingOptions {
  maxTokens: number;
  overlapTokens: number;
}

export type IngestionResult =
  | { status: 'ready'; chunkCount: number }
  | { status: 'skipped'; reason: string };

/**
 * A failure that will happen again on every retry (unreadable PDF, no text), so the
 * job should fail at once instead of using up its retries.
 */
export class PermanentIngestionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermanentIngestionError';
  }
}
