import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createOrg, type TestOrg } from '../../../../test/helpers/api.js';
import { insertDocumentWithChunks } from '../../../../test/helpers/knowledge.js';
import { resetTestDb, type TestDb } from '../../../../test/helpers/test-db.js';

vi.mock('../../../shared/db/client.js', async () => {
  const { createTestDb } = await import('../../../../test/helpers/test-db.js');
  return createTestDb();
});
// Query embeddings come from the deterministic fake (word overlap = similarity).
vi.mock('../../../shared/llm/providers.js', async () => {
  const { FakeEmbedder } = await import('../../../../test/helpers/fake-embedder.js');
  const embedder = new FakeEmbedder();
  return { getQueryEmbedder: () => embedder, getLlmClient: () => undefined };
});

const { createApp } = await import('../../../app.js');
const { db } = (await import('../../../shared/db/client.js')) as unknown as { db: TestDb };

const app = createApp();

describe('retrieval search', () => {
  let acme: TestOrg;
  let evergreen: TestOrg;
  let acmeKb: string;
  let acmeInternalKb: string;
  let evergreenKb: string;

  const search = (org: TestOrg, body: object) =>
    request(app).post('/api/v1/retrieval/search').set('x-api-key', org.apiKey).send(body);

  const createKb = async (org: TestOrg, name: string) =>
    (await request(app).post('/api/v1/knowledge-bases').set('x-api-key', org.apiKey).send({ name }))
      .body.id as string;

  beforeEach(async () => {
    await resetTestDb(db);
    acme = await createOrg(app, 'Acme Gadgets');
    evergreen = await createOrg(app, 'Evergreen Outfitters');
    acmeKb = await createKb(acme, 'Help Center');
    acmeInternalKb = await createKb(acme, 'Internal');
    evergreenKb = await createKb(evergreen, 'Help Center');

    // Both orgs have an almost identical refund sentence: a perfect test for leaks.
    await insertDocumentWithChunks(db, {
      orgId: acme.id,
      knowledgeBaseId: acmeKb,
      filename: 'refund-policy.txt',
      chunks: [
        'Refunds are accepted within 30 days of delivery.',
        'Standard shipping takes 3 to 5 business days.',
      ],
    });
    await insertDocumentWithChunks(db, {
      orgId: acme.id,
      knowledgeBaseId: acmeInternalKb,
      filename: 'staff-notes.txt',
      chunks: ['Refunds are approved by the warehouse team within days of delivery.'],
    });
    await insertDocumentWithChunks(db, {
      orgId: evergreen.id,
      knowledgeBaseId: evergreenKb,
      filename: 'returns-policy.txt',
      chunks: ['Refunds are accepted within 60 days of delivery.'],
    });
  });

  it('returns the most relevant chunk with its source document and score', async () => {
    const res = await search(acme, { query: 'refunds accepted within days of delivery' });

    expect(res.status).toBe(200);
    expect(res.body.found).toBe(true);
    const [best] = res.body.chunks;
    expect(best).toMatchObject({
      documentName: 'refund-policy.txt',
      knowledgeBaseId: acmeKb,
      content: 'Refunds are accepted within 30 days of delivery.',
    });
    expect(best.chunkId).toEqual(expect.any(String));
    expect(best.score).toBeGreaterThan(0.6);
    // Sorted by relevance, and the shipping chunk is below the threshold.
    const scores = res.body.chunks.map((c: { score: number }) => c.score);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    expect(res.body.chunks.map((c: { content: string }) => c.content)).not.toContain(
      'Standard shipping takes 3 to 5 business days.',
    );
  });

  it('returns found: false when nothing passes the similarity threshold', async () => {
    const res = await search(acme, { query: 'quantum zebra telescope' });
    expect(res.body).toEqual({ found: false, chunks: [] });
  });

  it('can be limited to specific knowledge bases', async () => {
    const res = await search(acme, {
      query: 'refunds within days of delivery',
      knowledgeBaseIds: [acmeInternalKb],
      minScore: 0.3,
    });
    expect(res.body.chunks.map((c: { documentName: string }) => c.documentName)).toEqual([
      'staff-notes.txt',
    ]);
  });

  describe('tenant isolation', () => {
    it("org B never retrieves org A's chunks, even for a near-identical match", async () => {
      const res = await search(evergreen, { query: 'refunds accepted within days of delivery', minScore: 0 });

      expect(res.body.found).toBe(true);
      expect(res.body.chunks).toHaveLength(1);
      expect(res.body.chunks[0].content).toBe('Refunds are accepted within 60 days of delivery.');
      expect(JSON.stringify(res.body)).not.toContain('30 days');
    });

    it("org B gets nothing when it names org A's knowledge base ids", async () => {
      const res = await search(evergreen, {
        query: 'refunds accepted within days of delivery',
        knowledgeBaseIds: [acmeKb, acmeInternalKb],
        minScore: 0,
      });
      expect(res.body).toEqual({ found: false, chunks: [] });
    });
  });

  it('validates the request', async () => {
    expect((await search(acme, { query: '' })).status).toBe(400);
    expect((await search(acme, { query: 'x', topK: 50 })).status).toBe(400);
    expect((await search(acme, { query: 'x', knowledgeBaseIds: ['nope'] })).status).toBe(400);
  });
});
