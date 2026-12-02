import { Worker } from 'bullmq';
import { env } from './config/env.js';
import { documentsService } from './features/documents/documents.service.js';
import { createIngestionProcessor } from './features/ingestion/ingestion.processor.js';
import type { IngestionResult } from './features/ingestion/ingestion.types.js';
import { closeDb } from './shared/db/client.js';
import { EMBEDDING_DIMENSIONS } from './shared/db/schema.js';
import { createEmbeddingProvider } from './shared/llm/embeddings.js';
import { logger } from './shared/logger/logger.js';
import { createQueueConnection } from './shared/queue/connection.js';
import { INGESTION_QUEUE_NAME, type IngestionJobData } from './shared/queue/ingestion-queue.js';

// Separate process from the API: slow PDF parsing and embedding calls never block HTTP
// requests, and workers can be scaled independently of the API.

const SHUTDOWN_TIMEOUT_MS = 30_000;

// The vector column has a fixed size; refuse to start instead of failing on every insert.
if (env.EMBEDDING_DIM !== EMBEDDING_DIMENSIONS) {
  logger.fatal(
    { EMBEDDING_DIM: env.EMBEDDING_DIM, columnDimensions: EMBEDDING_DIMENSIONS },
    'EMBEDDING_DIM does not match the database vector column; change the schema and re-embed first',
  );
  process.exit(1);
}

const processor = createIngestionProcessor({
  documents: documentsService,
  embedder: createEmbeddingProvider(),
  logger,
});

const worker = new Worker<IngestionJobData, IngestionResult>(INGESTION_QUEUE_NAME, processor, {
  connection: createQueueConnection('worker'),
  concurrency: env.INGESTION_CONCURRENCY,
});

worker.on('ready', () =>
  logger.info({ queue: INGESTION_QUEUE_NAME, concurrency: env.INGESTION_CONCURRENCY }, 'worker ready'),
);
worker.on('failed', (job, err) =>
  logger.warn({ jobId: job?.id, attemptsMade: job?.attemptsMade, err: err.message }, 'job attempt failed'),
);
worker.on('error', (err) => logger.error({ err }, 'worker error'));

let shuttingDown = false;

// worker.close() waits for running jobs to finish, so a deploy doesn't cut a document
// off halfway. Jobs still interrupted (e.g. a crash) are picked up again by BullMQ's
// stalled-job check, and the idempotent processor makes re-running them safe.
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'worker shutting down');
  setTimeout(() => {
    logger.error('worker shutdown timed out, forcing exit');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS).unref();

  await worker.close();
  await closeDb();
  logger.info('worker shutdown complete');
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'unhandled promise rejection in worker');
  void shutdown('unhandledRejection');
});
