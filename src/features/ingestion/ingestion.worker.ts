import { Worker } from 'bullmq';
import { env } from '../../config/env.js';
import { EMBEDDING_DIMENSIONS } from '../../shared/db/schema.js';
import { createEmbeddingProvider } from '../../shared/llm/embeddings.js';
import { logger } from '../../shared/logger/logger.js';
import { createQueueConnection } from '../../shared/queue/connection.js';
import { INGESTION_QUEUE_NAME, type IngestionJobData } from '../../shared/queue/ingestion-queue.js';
import { documentsService } from '../documents/documents.service.js';
import { createIngestionProcessor } from './ingestion.processor.js';
import type { IngestionResult } from './ingestion.types.js';

export interface IngestionWorkerHandle {
  /** Stops taking new jobs and waits for running ones to finish. */
  close(): Promise<void>;
}

/**
 * Starts the BullMQ worker that ingests documents. Used by src/worker.ts (its own process,
 * the normal setup) and by src/server.ts when RUN_WORKER_IN_API=true (single-process
 * hosting such as a free cloud tier).
 */
export function startIngestionWorker(): IngestionWorkerHandle {
  // The vector column has a fixed size; refuse to start instead of failing on every insert.
  if (env.EMBEDDING_DIM !== EMBEDDING_DIMENSIONS) {
    throw new Error(
      `EMBEDDING_DIM (${env.EMBEDDING_DIM}) does not match the database vector column (${EMBEDDING_DIMENSIONS}); change the schema and re-embed first`,
    );
  }

  const processor = createIngestionProcessor({
    documents: documentsService,
    embedder: createEmbeddingProvider(),
    logger,
  });

  const connection = createQueueConnection('worker');
  const worker = new Worker<IngestionJobData, IngestionResult>(INGESTION_QUEUE_NAME, processor, {
    connection,
    concurrency: env.INGESTION_CONCURRENCY,
  });

  worker.on('ready', () =>
    logger.info({ queue: INGESTION_QUEUE_NAME, concurrency: env.INGESTION_CONCURRENCY }, 'ingestion worker ready'),
  );
  worker.on('failed', (job, err) =>
    logger.warn({ jobId: job?.id, attemptsMade: job?.attemptsMade, err: err.message }, 'job attempt failed'),
  );
  worker.on('error', (err) => logger.error({ err }, 'worker error'));

  return {
    async close() {
      // close() waits for running jobs, so a deploy doesn't cut a document off halfway.
      await worker.close();
      await connection.quit().catch(() => connection.disconnect());
    },
  };
}
