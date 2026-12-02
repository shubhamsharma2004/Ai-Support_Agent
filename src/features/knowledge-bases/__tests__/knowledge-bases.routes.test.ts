import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createOrg, type TestOrg } from '../../../../test/helpers/api.js';
import { resetTestDb, type TestDb } from '../../../../test/helpers/test-db.js';

vi.mock('../../../shared/db/client.js', async () => {
  const { createTestDb } = await import('../../../../test/helpers/test-db.js');
  return createTestDb();
});
vi.mock('../../../shared/storage/file-storage.js', async () => {
  const { MemoryFileStorage } = await import('../../../../test/helpers/memory-storage.js');
  return { fileStorage: new MemoryFileStorage() };
});

const { createApp } = await import('../../../app.js');
const { db } = (await import('../../../shared/db/client.js')) as unknown as { db: TestDb };

const app = createApp();
const BASE = '/api/v1/knowledge-bases';

function as(org: TestOrg) {
  return {
    get: (path = '') => request(app).get(`${BASE}${path}`).set('x-api-key', org.apiKey),
    post: (body: object) => request(app).post(BASE).set('x-api-key', org.apiKey).send(body),
    patch: (path: string, body: object) =>
      request(app).patch(`${BASE}${path}`).set('x-api-key', org.apiKey).send(body),
    delete: (path: string) => request(app).delete(`${BASE}${path}`).set('x-api-key', org.apiKey),
  };
}

describe('knowledge bases API', () => {
  let acme: TestOrg;
  let evergreen: TestOrg;

  beforeEach(async () => {
    await resetTestDb(db);
    acme = await createOrg(app, 'Acme Gadgets');
    evergreen = await createOrg(app, 'Evergreen Outfitters');
  });

  it('requires a tenant API key', async () => {
    const res = await request(app).get(BASE);
    expect(res.status).toBe(401);
  });

  it('creates, reads, updates and deletes a knowledge base', async () => {
    const created = await as(acme).post({ name: 'Help Center', description: 'Public FAQ' });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ name: 'Help Center', description: 'Public FAQ' });
    const id = created.body.id as string;

    const fetched = await as(acme).get(`/${id}`);
    expect(fetched.status).toBe(200);

    const updated = await as(acme).patch(`/${id}`, { name: 'Help Centre', description: null });
    expect(updated.status).toBe(200);
    expect(updated.body).toMatchObject({ name: 'Help Centre', description: null });

    const deleted = await as(acme).delete(`/${id}`);
    expect(deleted.status).toBe(204);
    expect((await as(acme).get(`/${id}`)).status).toBe(404);
  });

  it('rejects duplicate names within an org but allows them across orgs', async () => {
    await as(acme).post({ name: 'Help Center' });

    const duplicate = await as(acme).post({ name: 'Help Center' });
    expect(duplicate.status).toBe(409);

    const otherOrg = await as(evergreen).post({ name: 'Help Center' });
    expect(otherOrg.status).toBe(201);
  });

  it('returns 409 when renaming onto an existing name', async () => {
    await as(acme).post({ name: 'Help Center' });
    const second = await as(acme).post({ name: 'Internal' });
    const res = await as(acme).patch(`/${second.body.id}`, { name: 'Help Center' });
    expect(res.status).toBe(409);
  });

  it('validates ids and bodies', async () => {
    expect((await as(acme).get('/not-a-uuid')).status).toBe(400);
    const created = await as(acme).post({ name: 'Help Center' });
    const empty = await as(acme).patch(`/${created.body.id}`, {});
    expect(empty.status).toBe(400);
    expect((await as(acme).post({ name: '   ' })).status).toBe(400);
  });

  describe('tenant isolation', () => {
    it("never exposes or modifies another org's knowledge base", async () => {
      const acmeKb = await as(acme).post({ name: 'Acme Secrets' });
      const id = acmeKb.body.id as string;

      // Evergreen knows the id but gets the same 404 as for an id that doesn't exist.
      expect((await as(evergreen).get(`/${id}`)).status).toBe(404);
      expect((await as(evergreen).patch(`/${id}`, { name: 'Hijacked' })).status).toBe(404);
      expect((await as(evergreen).delete(`/${id}`)).status).toBe(404);
      expect((await as(evergreen).get()).body.items).toEqual([]);

      // Acme's knowledge base is untouched.
      const stillThere = await as(acme).get(`/${id}`);
      expect(stillThere.status).toBe(200);
      expect(stillThere.body.name).toBe('Acme Secrets');
    });
  });
});
