import { readFile } from 'node:fs/promises';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createOrg, type TestOrg } from '../../../../test/helpers/api.js';
import { insertDocumentWithChunks } from '../../../../test/helpers/knowledge.js';
import type { MemoryFileStorage } from '../../../../test/helpers/memory-storage.js';
import { resetTestDb, type TestDb } from '../../../../test/helpers/test-db.js';

vi.mock('../../../shared/db/client.js', async () => {
  const { createTestDb } = await import('../../../../test/helpers/test-db.js');
  return createTestDb();
});
vi.mock('../../../shared/storage/file-storage.js', async () => {
  const { MemoryFileStorage } = await import('../../../../test/helpers/memory-storage.js');
  return { fileStorage: new MemoryFileStorage() };
});
// The queue is replaced by a spy: these tests check what gets queued, not Redis.
vi.mock('../../../shared/queue/ingestion-queue.js', () => ({
  enqueueIngestion: vi.fn(),
  removeIngestionJob: vi.fn(),
  closeIngestionQueue: vi.fn(),
}));

const { createApp } = await import('../../../app.js');
const { db } = (await import('../../../shared/db/client.js')) as unknown as { db: TestDb };
const { fileStorage } = (await import('../../../shared/storage/file-storage.js')) as unknown as {
  fileStorage: MemoryFileStorage;
};
const { enqueueIngestion, removeIngestionJob } = await import(
  '../../../shared/queue/ingestion-queue.js'
);

const app = createApp();
const SAMPLE_PDF = await readFile(
  new URL('../../../../sample-data/acme-gadgets/warranty-policy.pdf', import.meta.url),
);

describe('documents API', () => {
  let acme: TestOrg;
  let evergreen: TestOrg;
  let kbId: string;

  const docsUrl = (id = kbId) => `/api/v1/knowledge-bases/${id}/documents`;
  const upload = (org: TestOrg, content: Buffer | string, filename: string, kb = kbId) =>
    request(app)
      .post(docsUrl(kb))
      .set('x-api-key', org.apiKey)
      .attach('file', Buffer.from(content), filename);

  beforeEach(async () => {
    await resetTestDb(db);
    fileStorage.clear();
    vi.mocked(enqueueIngestion).mockReset().mockResolvedValue(undefined);
    vi.mocked(removeIngestionJob).mockReset().mockResolvedValue(undefined);

    acme = await createOrg(app, 'Acme Gadgets');
    evergreen = await createOrg(app, 'Evergreen Outfitters');
    const kb = await request(app)
      .post('/api/v1/knowledge-bases')
      .set('x-api-key', acme.apiKey)
      .send({ name: 'Help Center' });
    kbId = kb.body.id;
  });

  describe('upload', () => {
    it('stores a text file, records it as pending and queues it once', async () => {
      const res = await upload(acme, 'Refunds take 5 days.', 'refunds.txt');

      expect(res.status).toBe(202);
      expect(res.body).toMatchObject({
        filename: 'refunds.txt',
        mimeType: 'text/plain',
        sizeBytes: 20,
        status: 'pending',
        chunkCount: 0,
        knowledgeBaseId: kbId,
      });
      expect(res.body).not.toHaveProperty('storagePath');
      expect(enqueueIngestion).toHaveBeenCalledExactlyOnceWith({
        orgId: acme.id,
        documentId: res.body.id,
      });
      // Stored under generated ids, never under the user's filename.
      expect([...fileStorage.files.keys()]).toEqual([`${acme.id}/${kbId}/${res.body.id}.txt`]);
    });

    it('accepts a real PDF', async () => {
      const res = await upload(acme, SAMPLE_PDF, 'warranty.pdf');
      expect(res.status).toBe(202);
      expect(res.body.mimeType).toBe('application/pdf');
    });

    it('keeps UTF-8 filenames intact', async () => {
      const res = await upload(acme, 'hello', 'Rückgabe-Richtlinie.txt');
      expect(res.body.filename).toBe('Rückgabe-Richtlinie.txt');
    });

    it('rejects unsupported and disguised file types with 415', async () => {
      const docx = await upload(acme, 'PK fake zip', 'policy.docx');
      expect(docx.status).toBe(415);

      const fakePdf = await upload(acme, 'just text', 'policy.pdf');
      expect(fakePdf.status).toBe(415);
      expect(fakePdf.body.error.message).toMatch(/not a PDF/);

      const binaryTxt = await upload(acme, Buffer.from([0x00, 0xff, 0x10]), 'notes.txt');
      expect(binaryTxt.status).toBe(415);

      expect(enqueueIngestion).not.toHaveBeenCalled();
      expect(fileStorage.files.size).toBe(0);
    });

    it('rejects files over the size limit with 413', async () => {
      const tooBig = Buffer.alloc(11 * 1024 * 1024, 'a'); // limit is 10 MB
      const res = await upload(acme, tooBig, 'big.txt');
      expect(res.status).toBe(413);
    });

    it('requires a file', async () => {
      const res = await request(app).post(docsUrl()).set('x-api-key', acme.apiKey).field('x', '1');
      expect(res.status).toBe(400);
      expect(res.body.error.message).toMatch(/"file"/);
    });

    it('rejects the same file twice and points to the existing document', async () => {
      const first = await upload(acme, 'Refunds take 5 days.', 'refunds.txt');
      const again = await upload(acme, 'Refunds take 5 days.', 'refunds-copy.txt');

      expect(again.status).toBe(409);
      expect(again.body.error.details.existingDocumentId).toBe(first.body.id);
      expect(enqueueIngestion).toHaveBeenCalledTimes(1);
    });

    it('marks the document failed and returns 503 when the queue is down', async () => {
      vi.mocked(enqueueIngestion).mockRejectedValue(new Error('ECONNREFUSED'));
      const res = await upload(acme, 'Refunds take 5 days.', 'refunds.txt');
      expect(res.status).toBe(503);

      const list = await request(app).get(docsUrl()).set('x-api-key', acme.apiKey);
      expect(list.body.items[0]).toMatchObject({ status: 'failed' });
      expect(list.body.items[0].errorMessage).toMatch(/reindex/);
    });
  });

  describe('list, get, delete, reindex', () => {
    it('lists documents with an optional status filter', async () => {
      await upload(acme, 'one', 'one.txt');
      await upload(acme, 'two', 'two.txt');

      const all = await request(app).get(docsUrl()).set('x-api-key', acme.apiKey);
      expect(all.body.items.map((d: { filename: string }) => d.filename)).toEqual(['one.txt', 'two.txt']);

      const ready = await request(app).get(`${docsUrl()}?status=ready`).set('x-api-key', acme.apiKey);
      expect(ready.body.items).toEqual([]);

      const invalid = await request(app).get(`${docsUrl()}?status=done`).set('x-api-key', acme.apiKey);
      expect(invalid.status).toBe(400);
    });

    it('deletes the document, its file and its queued job', async () => {
      const doc = await upload(acme, 'Refunds take 5 days.', 'refunds.txt');
      const url = `${docsUrl()}/${doc.body.id}`;

      const res = await request(app).delete(url).set('x-api-key', acme.apiKey);
      expect(res.status).toBe(204);
      expect(fileStorage.files.size).toBe(0);
      expect(removeIngestionJob).toHaveBeenCalledWith(doc.body.id);
      expect((await request(app).get(url).set('x-api-key', acme.apiKey)).status).toBe(404);
    });

    it('reindex resets the status to pending and queues the document again', async () => {
      vi.mocked(enqueueIngestion).mockRejectedValueOnce(new Error('redis down'));
      const doc = await upload(acme, 'Refunds take 5 days.', 'refunds.txt'); // ends up "failed"
      expect(doc.status).toBe(503);
      const [failed] = (await request(app).get(docsUrl()).set('x-api-key', acme.apiKey)).body.items;

      const res = await request(app)
        .post(`${docsUrl()}/${failed.id}/reindex`)
        .set('x-api-key', acme.apiKey);
      expect(res.status).toBe(202);
      expect(res.body).toMatchObject({ status: 'pending', errorMessage: null });
      expect(enqueueIngestion).toHaveBeenLastCalledWith({ orgId: acme.id, documentId: failed.id });
    });

    it('returns 404 when the document belongs to a different knowledge base', async () => {
      const doc = await upload(acme, 'Refunds take 5 days.', 'refunds.txt');
      const otherKb = await request(app)
        .post('/api/v1/knowledge-bases')
        .set('x-api-key', acme.apiKey)
        .send({ name: 'Internal' });

      const res = await request(app)
        .get(`${docsUrl(otherKb.body.id)}/${doc.body.id}`)
        .set('x-api-key', acme.apiKey);
      expect(res.status).toBe(404);
    });

    it('deleting the knowledge base also removes its files', async () => {
      await upload(acme, 'Refunds take 5 days.', 'refunds.txt');
      await request(app).delete(`/api/v1/knowledge-bases/${kbId}`).set('x-api-key', acme.apiKey);
      expect(fileStorage.files.size).toBe(0);
    });
  });

  describe('viewing documents', () => {
    it('returns the original file with its type and filename', async () => {
      const doc = await upload(acme, SAMPLE_PDF, 'Garantie Rückgabe.pdf');
      const res = await request(app)
        .get(`${docsUrl()}/${doc.body.id}/file`)
        .set('x-api-key', acme.apiKey)
        .buffer(true)
        .parse((response, done) => {
          const chunks: Buffer[] = [];
          response.on('data', (c: Buffer) => chunks.push(c));
          response.on('end', () => done(null, Buffer.concat(chunks)));
        });

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('application/pdf');
      expect(res.headers['content-disposition']).toContain("filename*=UTF-8''Garantie%20R%C3%BCckgabe.pdf");
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(Buffer.compare(res.body as Buffer, SAMPLE_PDF)).toBe(0);
    });

    it('serves text files as UTF-8 plain text', async () => {
      const doc = await upload(acme, 'Café opens at 9.', 'hours.txt');
      const res = await request(app).get(`${docsUrl()}/${doc.body.id}/file`).set('x-api-key', acme.apiKey);
      expect(res.headers['content-type']).toBe('text/plain; charset=utf-8');
      expect(res.text).toBe('Café opens at 9.');
    });

    it('lists the stored chunks in order', async () => {
      const { document } = await insertDocumentWithChunks(db, {
        orgId: acme.id,
        knowledgeBaseId: kbId,
        filename: 'policy.txt',
        chunks: ['First part.', 'Second part.', 'Third part.'],
      });
      const res = await request(app).get(`${docsUrl()}/${document.id}/chunks`).set('x-api-key', acme.apiKey);
      expect(res.status).toBe(200);
      expect(res.body.items.map((c: { chunkIndex: number; content: string }) => [c.chunkIndex, c.content])).toEqual([
        [0, 'First part.'],
        [1, 'Second part.'],
        [2, 'Third part.'],
      ]);
      expect(res.body.items[0]).not.toHaveProperty('embedding');
    });

    it('explains when the original file is no longer stored', async () => {
      // The helper creates the row and chunks but no stored file (like a lost temporary disk).
      const { document } = await insertDocumentWithChunks(db, {
        orgId: acme.id,
        knowledgeBaseId: kbId,
        filename: 'old.txt',
        chunks: ['text'],
      });
      const res = await request(app).get(`${docsUrl()}/${document.id}/file`).set('x-api-key', acme.apiKey);
      expect(res.status).toBe(404);
      expect(res.body.error.message).toMatch(/no longer stored/);
    });

    it("doesn't let another org view the file or chunks", async () => {
      const doc = await upload(acme, 'Acme internal pricing.', 'pricing.txt');
      for (const suffix of ['file', 'chunks']) {
        const res = await request(app)
          .get(`${docsUrl()}/${doc.body.id}/${suffix}`)
          .set('x-api-key', evergreen.apiKey);
        expect(res.status).toBe(404);
      }
    });
  });

  describe('tenant isolation', () => {
    it("can't upload to, read, reindex or delete another org's documents", async () => {
      const doc = await upload(acme, 'Acme internal pricing.', 'pricing.txt');
      const url = `${docsUrl()}/${doc.body.id}`;
      const asEvergreen = { 'x-api-key': evergreen.apiKey };

      expect((await upload(evergreen, 'sneaky', 'sneaky.txt')).status).toBe(404);
      expect((await request(app).get(docsUrl()).set(asEvergreen)).status).toBe(404);
      expect((await request(app).get(url).set(asEvergreen)).status).toBe(404);
      expect((await request(app).post(`${url}/reindex`).set(asEvergreen)).status).toBe(404);
      expect((await request(app).delete(url).set(asEvergreen)).status).toBe(404);

      // Still there for its owner, and nothing extra was queued.
      expect((await request(app).get(url).set('x-api-key', acme.apiKey)).status).toBe(200);
      expect(enqueueIngestion).toHaveBeenCalledTimes(1);
    });
  });
});
