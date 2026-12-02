import { readFile } from 'node:fs/promises';
import pino from 'pino';
import request from 'supertest';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createOrg, type TestOrg } from '../../test/helpers/api.js';
import { FakeEmbedder } from '../../test/helpers/fake-embedder.js';
import { MemoryRateLimitStore } from '../../test/helpers/memory-rate-limit-store.js';
import { ScriptedLlm } from '../../test/helpers/scripted-llm.js';
import type { TestDb } from '../../test/helpers/test-db.js';
import type { ChatRequest, LlmClient } from '../shared/llm/chat.js';
import type { IngestionJobData } from '../shared/queue/ingestion-queue.js';

// End to end through the real code paths: HTTP upload -> queue -> ingestion processor
// (extract, chunk, embed, store) -> chat -> agent -> tool -> vector search -> reply.
// Only the outside world is replaced: Postgres runs in-process (PGlite), files are kept in
// memory, the queue is captured, and the LLM and embeddings are deterministic fakes.

vi.mock('../shared/db/client.js', async () => {
  const { createTestDb } = await import('../../test/helpers/test-db.js');
  return createTestDb();
});
vi.mock('../shared/storage/file-storage.js', async () => {
  const { MemoryFileStorage } = await import('../../test/helpers/memory-storage.js');
  return { fileStorage: new MemoryFileStorage() };
});
const queued = vi.hoisted(() => [] as IngestionJobData[]);
vi.mock('../shared/queue/ingestion-queue.js', () => ({
  enqueueIngestion: async (job: IngestionJobData) => {
    queued.push(job);
  },
  removeIngestionJob: async () => {},
  closeIngestionQueue: async () => {},
}));
const llmHolder = vi.hoisted(() => ({ current: undefined as LlmClient | undefined }));
vi.mock('../shared/llm/providers.js', async () => {
  const { FakeEmbedder: Embedder } = await import('../../test/helpers/fake-embedder.js');
  const embedder = new Embedder();
  return { getQueryEmbedder: () => embedder, getLlmClient: () => llmHolder.current };
});

const { createApp } = await import('../app.js');
const { env } = await import('../config/env.js');
const { db } = (await import('../shared/db/client.js')) as unknown as { db: TestDb };
const { customers } = await import('../shared/db/schema.js');
const { documentsService } = await import('../features/documents/documents.service.js');
const { createIngestionProcessor } = await import('../features/ingestion/ingestion.processor.js');

const app = createApp({ rateLimitStore: new MemoryRateLimitStore() });
const REFUND_POLICY = await readFile(
  new URL('../../sample-data/acme-gadgets/refund-policy.txt', import.meta.url),
);
const QUESTION_QUERY = 'opened items restocking fee refund';

/** The tool result message the model received for the last tool call. */
const lastToolResult = (req: ChatRequest) => String(req.messages.at(-1)?.content ?? '');

describe('upload -> ingest -> chat (integration)', () => {
  let acme: TestOrg;
  let evergreen: TestOrg;
  let acmeKbId: string;
  let documentId: string;

  async function chatAs(org: TestOrg, message: string) {
    const [customer] = await db
      .insert(customers)
      .values({ orgId: org.id, name: 'Alex Morgan', email: `alex-${org.slug}@example.com` })
      .returning();
    const conversation = await request(app)
      .post('/api/v1/conversations')
      .set('x-api-key', org.apiKey)
      .send({ customerId: customer!.id });
    return request(app)
      .post(`/api/v1/conversations/${conversation.body.id}/messages`)
      .set('x-api-key', org.apiKey)
      .send({ message });
  }

  beforeAll(async () => {
    // The fake embedder scores by word overlap, which gives lower similarities for a long
    // policy text than a real embedding model would, so the threshold is lowered here.
    env.RETRIEVAL_MIN_SCORE = 0.15;

    acme = await createOrg(app, 'Acme Gadgets');
    evergreen = await createOrg(app, 'Evergreen Outfitters');
    for (const org of [acme, evergreen]) {
      await request(app).post('/api/v1/knowledge-bases').set('x-api-key', org.apiKey).send({ name: 'Help Center' });
    }
    acmeKbId = (await request(app).get('/api/v1/knowledge-bases').set('x-api-key', acme.apiKey)).body.items[0].id;
  });

  it('1. upload: the API stores the file and queues one job', async () => {
    const res = await request(app)
      .post(`/api/v1/knowledge-bases/${acmeKbId}/documents`)
      .set('x-api-key', acme.apiKey)
      .attach('file', REFUND_POLICY, 'refund-policy.txt');

    expect(res.status).toBe(202);
    expect(res.body.status).toBe('pending');
    documentId = res.body.id;
    expect(queued).toEqual([{ orgId: acme.id, documentId }]);
  });

  it('2. ingest: the worker processor turns the file into searchable chunks', async () => {
    const processor = createIngestionProcessor({
      documents: documentsService,
      embedder: new FakeEmbedder(),
      logger: pino({ level: 'silent' }),
    });
    const result = await processor({ id: documentId, data: queued[0]!, attemptsMade: 0, opts: { attempts: 3 } });
    expect(result).toMatchObject({ status: 'ready' });

    const doc = await request(app)
      .get(`/api/v1/knowledge-bases/${acmeKbId}/documents/${documentId}`)
      .set('x-api-key', acme.apiKey);
    expect(doc.body).toMatchObject({ status: 'ready', errorMessage: null });
    expect(doc.body.chunkCount).toBeGreaterThan(0);
  });

  it('3. chat: the agent searches the uploaded document and answers with a citation', async () => {
    llmHolder.current = new ScriptedLlm([
      { toolCalls: [{ id: 'call_1', name: 'search_knowledge_base', arguments: JSON.stringify({ query: QUESTION_QUERY }) }] },
      (req) => {
        // The answer is only "correct" if the retrieved text really contains the fact.
        expect(lastToolResult(req)).toContain('15% restocking fee');
        return { content: 'Opened items that are not defective have a 15% restocking fee (source: refund-policy.txt).' };
      },
    ]);

    const res = await chatAs(acme, 'Can I return an opened item? Is there a fee?');

    expect(res.status).toBe(200);
    expect(res.body.reply).toContain('15% restocking fee');
    expect(res.body.toolsUsed).toEqual([{ name: 'search_knowledge_base', ok: true, deduplicated: false }]);
    expect(res.body.citations).toEqual([
      expect.objectContaining({ documentId, documentName: 'refund-policy.txt' }),
    ]);
  });

  it("4. isolation: another org asking the same question finds nothing of Acme's", async () => {
    llmHolder.current = new ScriptedLlm([
      { toolCalls: [{ id: 'call_2', name: 'search_knowledge_base', arguments: JSON.stringify({ query: QUESTION_QUERY }) }] },
      (req) => {
        expect(lastToolResult(req)).toContain('"found":false');
        expect(lastToolResult(req)).not.toContain('restocking');
        return { content: "I'm sorry, I don't have information about that." };
      },
    ]);

    const res = await chatAs(evergreen, 'Can I return an opened item? Is there a fee?');
    expect(res.status).toBe(200);
    expect(res.body.citations).toEqual([]);
  });
});
