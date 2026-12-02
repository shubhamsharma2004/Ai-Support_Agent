import { readFile } from 'node:fs/promises';
import { UnrecoverableError } from 'bullmq';
import { eq } from 'drizzle-orm';
import OpenAI from 'openai';
import pino from 'pino';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeEmbedder } from '../../../../test/helpers/fake-embedder.js';
import type { MemoryFileStorage } from '../../../../test/helpers/memory-storage.js';
import { resetTestDb, type TestDb } from '../../../../test/helpers/test-db.js';
import type { IngestionJob } from '../ingestion.processor.js';

vi.mock('../../../shared/db/client.js', async () => {
  const { createTestDb } = await import('../../../../test/helpers/test-db.js');
  return createTestDb();
});
vi.mock('../../../shared/storage/file-storage.js', async () => {
  const { MemoryFileStorage } = await import('../../../../test/helpers/memory-storage.js');
  return { fileStorage: new MemoryFileStorage() };
});
vi.mock('../../../shared/queue/ingestion-queue.js', () => ({
  enqueueIngestion: vi.fn().mockResolvedValue(undefined),
  removeIngestionJob: vi.fn(),
}));

const { db } = (await import('../../../shared/db/client.js')) as unknown as { db: TestDb };
const { fileStorage } = (await import('../../../shared/storage/file-storage.js')) as unknown as {
  fileStorage: MemoryFileStorage;
};
const { documentChunks, documents, knowledgeBases, organizations } = await import(
  '../../../shared/db/schema.js'
);
const { documentsService } = await import('../../documents/documents.service.js');
const { createIngestionProcessor } = await import('../ingestion.processor.js');

const SAMPLE_PDF = await readFile(
  new URL('../../../../sample-data/acme-gadgets/warranty-policy.pdf', import.meta.url),
);
// ~40 sentences of ~200 characters: several 800-token chunks.
const LONG_TEXT = Array.from(
  { length: 40 },
  (_, i) =>
    `Section ${i} of the handbook describes how customers can return product ${i}, how long refunds take, which items are excluded and which documents are needed to prove the purchase date.`,
).join('\n');

const silentLogger = pino({ level: 'silent' });

describe('ingestion processor', () => {
  let orgId: string;
  let kbId: string;
  let embedder: FakeEmbedder;
  let process: ReturnType<typeof createIngestionProcessor>;

  const job = (documentId: string, attemptsMade = 0): IngestionJob => ({
    id: documentId,
    data: { orgId, documentId },
    attemptsMade,
    opts: { attempts: 3 },
  });

  const uploadDoc = async (content: Buffer | string, filename: string) =>
    documentsService.upload(orgId, kbId, { originalName: filename, buffer: Buffer.from(content) });

  const getDoc = async (id: string) => {
    const [row] = await db.select().from(documents).where(eq(documents.id, id));
    return row;
  };
  const getChunks = (id: string) =>
    db.select().from(documentChunks).where(eq(documentChunks.documentId, id));

  beforeEach(async () => {
    await resetTestDb(db);
    fileStorage.clear();
    const [org] = await db
      .insert(organizations)
      .values({ name: 'Acme', slug: 'acme', apiKeyHash: 'h', apiKeyPrefix: 'sa_' })
      .returning();
    const [kb] = await db.insert(knowledgeBases).values({ orgId: org!.id, name: 'Help' }).returning();
    orgId = org!.id;
    kbId = kb!.id;
    embedder = new FakeEmbedder();
    process = createIngestionProcessor({ documents: documentsService, embedder, logger: silentLogger });
  });

  it('extracts, chunks, embeds and stores a document, then marks it ready', async () => {
    const doc = await uploadDoc(LONG_TEXT, 'handbook.txt');

    const result = await process(job(doc.id));

    const chunks = await getChunks(doc.id);
    expect(result).toEqual({ status: 'ready', chunkCount: chunks.length });
    expect(chunks.length).toBeGreaterThan(1);
    expect(await getDoc(doc.id)).toMatchObject({
      status: 'ready',
      chunkCount: chunks.length,
      errorMessage: null,
    });
    for (const chunk of chunks) {
      expect(chunk).toMatchObject({ orgId, knowledgeBaseId: kbId });
      expect(chunk.embedding).toHaveLength(768);
    }
    expect(chunks.map((c) => c.chunkIndex).sort((a, b) => a - b)).toEqual(
      chunks.map((_, i) => i),
    );
  });

  it('is idempotent: processing the same document again does not duplicate chunks', async () => {
    const doc = await uploadDoc(LONG_TEXT, 'handbook.txt');

    await process(job(doc.id));
    const firstRun = await getChunks(doc.id);
    await process(job(doc.id));
    const secondRun = await getChunks(doc.id);

    expect(secondRun).toHaveLength(firstRun.length);
    expect((await getDoc(doc.id))?.chunkCount).toBe(firstRun.length);
    expect(embedder.calls).toHaveLength(2);
  });

  it('ingests the sample PDF', async () => {
    const doc = await uploadDoc(SAMPLE_PDF, 'warranty.pdf');
    await process(job(doc.id));
    const [chunk] = await getChunks(doc.id);
    expect(chunk?.content).toContain('1-year limited warranty from the date of delivery');
  });

  it('skips a document that was deleted after being queued', async () => {
    const doc = await uploadDoc('Refunds take 5 days.', 'refunds.txt');
    await documentsService.delete(orgId, kbId, doc.id);

    await expect(process(job(doc.id))).resolves.toEqual({
      status: 'skipped',
      reason: 'document deleted',
    });
    expect(embedder.calls).toHaveLength(0);
  });

  it('fails a document without text at once, without retrying', async () => {
    const doc = await uploadDoc('   \n\n   ', 'empty.txt');

    await expect(process(job(doc.id))).rejects.toBeInstanceOf(UnrecoverableError);
    expect(await getDoc(doc.id)).toMatchObject({ status: 'failed' });
    expect((await getDoc(doc.id))?.errorMessage).toMatch(/No text could be extracted/);
  });

  it('keeps the document "processing" while retries remain, and fails it on the last attempt', async () => {
    const doc = await uploadDoc('Refunds take 5 days.', 'refunds.txt');
    embedder.failWith = new Error('socket hang up');

    await expect(process(job(doc.id, 0))).rejects.toThrow('socket hang up');
    expect(await getDoc(doc.id)).toMatchObject({ status: 'processing', errorMessage: null });

    await expect(process(job(doc.id, 2))).rejects.toThrow('socket hang up');
    expect(await getDoc(doc.id)).toMatchObject({
      status: 'failed',
      errorMessage: 'Unexpected error while processing the document',
    });
  });

  it('does not retry when the embedding API rejects the request (e.g. bad API key)', async () => {
    const doc = await uploadDoc('Refunds take 5 days.', 'refunds.txt');
    embedder.failWith = OpenAI.APIError.generate(
      401,
      { error: { message: 'API key not valid' } },
      'API key not valid',
      new Headers(),
    );

    await expect(process(job(doc.id, 0))).rejects.toBeInstanceOf(UnrecoverableError);
    const failed = await getDoc(doc.id);
    expect(failed).toMatchObject({ status: 'failed' });
    // The stored message is safe to show: no provider response text.
    expect(failed?.errorMessage).toBe('Embedding failed: provider returned HTTP 401');
  });
});
