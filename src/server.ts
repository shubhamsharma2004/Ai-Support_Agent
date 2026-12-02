import { createApp } from './app.js';
import { env } from './config/env.js';
import {
  startIngestionWorker,
  type IngestionWorkerHandle,
} from './features/ingestion/ingestion.worker.js';
import { closeDb } from './shared/db/client.js';
import { logger } from './shared/logger/logger.js';
import { closeIngestionQueue } from './shared/queue/ingestion-queue.js';
import { closeRedis } from './shared/redis/redis.js';

const SHUTDOWN_TIMEOUT_MS = 10_000;

const app = createApp();

// Single-process hosting (e.g. a free cloud tier that allows one service): run the
// ingestion worker inside the API process. Normally the worker is its own process.
let worker: IngestionWorkerHandle | undefined;
if (env.RUN_WORKER_IN_API) {
  try {
    worker = startIngestionWorker();
  } catch (err) {
    logger.fatal({ err }, 'could not start the in-process ingestion worker');
    process.exit(1);
  }
}

const server = app.listen(env.PORT, (err?: Error) => {
  if (err) {
    logger.fatal({ err }, 'failed to start HTTP server');
    process.exit(1);
  }
  logger.info(
    { port: env.PORT, env: env.NODE_ENV, workerInProcess: env.RUN_WORKER_IN_API },
    'API listening',
  );
});

let shuttingDown = false;

// Graceful shutdown: stop accepting connections, let in-flight requests (and running
// ingestion jobs) finish, then release pooled connections. A hard timeout prevents hanging.
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down');

  setTimeout(() => {
    logger.error('graceful shutdown timed out, forcing exit');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS).unref();

  server.close(async () => {
    await worker?.close();
    await Promise.allSettled([closeDb(), closeRedis(), closeIngestionQueue()]);
    logger.info('shutdown complete');
    process.exit(0);
  });
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

// State is unknown after these, so log and restart cleanly rather than limp on.
process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'unhandled promise rejection');
  void shutdown('unhandledRejection');
});
process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'uncaught exception');
  void shutdown('uncaughtException');
});
