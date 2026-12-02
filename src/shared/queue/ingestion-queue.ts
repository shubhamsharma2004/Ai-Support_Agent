import { Queue, type JobsOptions } from 'bullmq';
import type { Redis } from 'ioredis';
import { logger } from '../logger/logger.js';
import { withTimeout } from '../utils/with-timeout.js';
import { createQueueConnection } from './connection.js';

export const INGESTION_QUEUE_NAME = 'document-ingestion';

/** orgId travels with the job so the worker's queries are tenant-scoped too. */
export interface IngestionJobData {
  orgId: string;
  documentId: string;
}

export const INGESTION_JOB_OPTIONS: JobsOptions = {
  attempts: 3,
  // Waits 5s, then 10s between attempts: long enough for a provider rate limit to reset.
  backoff: { type: 'exponential', delay: 5_000 },
  // Finished jobs are removed so the same document id can be queued again (reindex).
  // The outcome is kept on the document row (status, error_message), not in Redis.
  removeOnComplete: true,
  removeOnFail: true,
};

const ENQUEUE_TIMEOUT_MS = 5_000;

// Created on first use, so importing this module (e.g. in tests) never opens a connection.
let queue: Queue<IngestionJobData> | undefined;
let connection: Redis | undefined;

function getQueue(): Queue<IngestionJobData> {
  if (!queue) {
    connection = createQueueConnection('producer');
    queue = new Queue<IngestionJobData>(INGESTION_QUEUE_NAME, {
      connection,
      defaultJobOptions: INGESTION_JOB_OPTIONS,
    });
  }
  return queue;
}

/**
 * jobId = documentId: BullMQ ignores an add() whose jobId is already waiting or running,
 * so double-clicking "upload" or "reindex" can't process the same document twice at once.
 */
export async function enqueueIngestion(data: IngestionJobData): Promise<void> {
  await withTimeout(
    getQueue().add('ingest-document', data, { jobId: data.documentId }),
    ENQUEUE_TIMEOUT_MS,
    'enqueue ingestion job',
  );
}

/** Best effort: drops a job that hasn't started yet. A running job notices the deleted document and stops. */
export async function removeIngestionJob(documentId: string): Promise<void> {
  try {
    const job = await withTimeout(getQueue().getJob(documentId), ENQUEUE_TIMEOUT_MS, 'get job');
    if (job && !(await job.isActive())) await job.remove();
  } catch (err) {
    logger.warn({ err, documentId }, 'could not remove ingestion job');
  }
}

export async function closeIngestionQueue(): Promise<void> {
  await queue?.close();
  // BullMQ doesn't close a connection it was given, and an open socket keeps the process
  // alive (scripts like the seed would never exit), so it is closed here explicitly.
  await connection?.quit().catch(() => connection?.disconnect());
  queue = undefined;
  connection = undefined;
}
