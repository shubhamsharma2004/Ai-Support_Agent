import { describe, expect, it, vi } from 'vitest';

const add = vi.fn().mockResolvedValue({});
const constructed: { name: string; options: Record<string, unknown> }[] = [];

vi.mock('bullmq', () => ({
  Queue: class {
    add = add;
    constructor(name: string, options: Record<string, unknown>) {
      constructed.push({ name, options });
    }
  },
}));
vi.mock('../connection.js', () => ({ createQueueConnection: vi.fn(() => ({})) }));

const { enqueueIngestion, INGESTION_JOB_OPTIONS, INGESTION_QUEUE_NAME } = await import(
  '../ingestion-queue.js'
);

describe('enqueueIngestion', () => {
  it('uses the document id as the job id, so a document is never queued twice at once', async () => {
    await enqueueIngestion({ orgId: 'org-1', documentId: 'doc-1' });
    await enqueueIngestion({ orgId: 'org-1', documentId: 'doc-1' });

    expect(add).toHaveBeenCalledWith('ingest-document', { orgId: 'org-1', documentId: 'doc-1' }, {
      jobId: 'doc-1',
    });
    // One queue instance (and Redis connection) is reused for every call.
    expect(constructed).toHaveLength(1);
    expect(constructed[0]).toMatchObject({
      name: INGESTION_QUEUE_NAME,
      options: { defaultJobOptions: INGESTION_JOB_OPTIONS },
    });
  });

  it('retries failed jobs 3 times with exponential backoff', () => {
    expect(INGESTION_JOB_OPTIONS).toMatchObject({
      attempts: 3,
      backoff: { type: 'exponential' },
    });
  });
});
