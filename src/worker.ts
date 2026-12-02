import { startIngestionWorker } from './features/ingestion/ingestion.worker.js';
import { closeDb } from './shared/db/client.js';
import { logger } from './shared/logger/logger.js';

// Separate process from the API: slow PDF parsing and embedding calls never block HTTP
// requests, and workers can be scaled independently of the API.

const SHUTDOWN_TIMEOUT_MS = 30_000;

let worker: ReturnType<typeof startIngestionWorker>;
try {
  worker = startIngestionWorker();
} catch (err) {
  logger.fatal({ err }, 'could not start the ingestion worker');
  process.exit(1);
}

let shuttingDown = false;

// Jobs interrupted by a crash are picked up again by BullMQ's stalled-job check, and the
// idempotent processor makes re-running them safe.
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
