import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createOrg, TEST_ADMIN_KEY } from '../../../../test/helpers/api.js';
import { resetTestDb, type TestDb } from '../../../../test/helpers/test-db.js';

// Real Postgres (PGlite in memory) with the real migrations instead of the pg pool.
vi.mock('../../../shared/db/client.js', async () => {
  const { createTestDb } = await import('../../../../test/helpers/test-db.js');
  return createTestDb();
});

const { createApp } = await import('../../../app.js');
const { db } = (await import('../../../shared/db/client.js')) as unknown as { db: TestDb };
const { slugify } = await import('../organizations.service.js');

const app = createApp();
const admin = (req: request.Test) => req.set('x-admin-key', TEST_ADMIN_KEY);

describe('admin organizations API', () => {
  beforeEach(() => resetTestDb(db));

  it('rejects requests without a valid admin key', async () => {
    const missing = await request(app).get('/api/v1/admin/organizations');
    expect(missing.status).toBe(401);

    const wrong = await request(app)
      .get('/api/v1/admin/organizations')
      .set('x-admin-key', 'not-the-admin-key-at-all-nope');
    expect(wrong.status).toBe(401);
  });

  it('creates an organization and returns its API key exactly once', async () => {
    const res = await admin(request(app).post('/api/v1/admin/organizations')).send({
      name: 'Acme Gadgets',
    });

    expect(res.status).toBe(201);
    expect(res.body.apiKey).toMatch(/^sa_[\w-]{32}$/);
    expect(res.body.organization).toMatchObject({ name: 'Acme Gadgets', slug: 'acme-gadgets' });
    expect(res.body.apiKey.startsWith(res.body.organization.apiKeyPrefix)).toBe(true);
    // The hash is an internal detail and must never leave the server.
    expect(JSON.stringify(res.body)).not.toContain('apiKeyHash');

    const list = await admin(request(app).get('/api/v1/admin/organizations'));
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0]).not.toHaveProperty('apiKey');
  });

  it('returns 409 when the slug is already taken', async () => {
    await createOrg(app, 'Acme Gadgets');
    const res = await admin(request(app).post('/api/v1/admin/organizations')).send({
      name: 'Another Acme',
      slug: 'acme-gadgets',
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CONFLICT');
  });

  it('validates the request body', async () => {
    const res = await admin(request(app).post('/api/v1/admin/organizations')).send({
      name: 'A',
      slug: 'Not A Slug',
    });
    expect(res.status).toBe(400);
    const paths = res.body.error.details.map((d: { path: string }) => d.path);
    expect(paths).toEqual(expect.arrayContaining(['name', 'slug']));
  });
});

describe('current organization API', () => {
  beforeEach(() => resetTestDb(db));

  it('authenticates with the org API key', async () => {
    const org = await createOrg(app, 'Acme Gadgets');

    const res = await request(app).get('/api/v1/organization').set('x-api-key', org.apiKey);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(org.id);

    const missing = await request(app).get('/api/v1/organization');
    expect(missing.status).toBe(401);

    const invalid = await request(app).get('/api/v1/organization').set('x-api-key', 'sa_wrong');
    expect(invalid.status).toBe(401);
    expect(invalid.body.error.message).toBe('Invalid API key');
  });

  it('starts every org with an active default system prompt (version 1)', async () => {
    const org = await createOrg(app, 'Acme Gadgets');
    const res = await request(app)
      .get('/api/v1/organization/system-prompt')
      .set('x-api-key', org.apiKey);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ version: 1, isActive: true });
    expect(res.body.content).toContain('Acme Gadgets');
  });

  it('versions system prompt changes and supports rollback', async () => {
    const org = await createOrg(app, 'Acme Gadgets');
    const auth = (req: request.Test) => req.set('x-api-key', org.apiKey);

    const v2 = await auth(request(app).put('/api/v1/organization/system-prompt')).send({
      content: 'You are Gizmo, the cheerful Acme support bot.',
    });
    expect(v2.status).toBe(201);
    expect(v2.body).toMatchObject({ version: 2, isActive: true });

    const versions = await auth(request(app).get('/api/v1/organization/system-prompt/versions'));
    expect(versions.body.items.map((v: { version: number; isActive: boolean }) => [v.version, v.isActive]))
      .toEqual([
        [2, true],
        [1, false],
      ]);

    const rollback = await auth(
      request(app).post('/api/v1/organization/system-prompt/versions/1/activate'),
    );
    expect(rollback.status).toBe(200);
    const active = await auth(request(app).get('/api/v1/organization/system-prompt'));
    expect(active.body.version).toBe(1);
  });

  it('returns 404 for an unknown prompt version and keeps the current one active', async () => {
    const org = await createOrg(app, 'Acme Gadgets');
    const auth = (req: request.Test) => req.set('x-api-key', org.apiKey);

    const res = await auth(
      request(app).post('/api/v1/organization/system-prompt/versions/99/activate'),
    );
    expect(res.status).toBe(404);

    // The deactivation inside the failed transaction was rolled back.
    const active = await auth(request(app).get('/api/v1/organization/system-prompt'));
    expect(active.status).toBe(200);
    expect(active.body.version).toBe(1);
  });

  it('previews the full system prompt: rules, platform persona and this org\'s persona', async () => {
    const org = await createOrg(app, 'Gada Electronics');
    const res = await request(app).get('/api/v1/agent/system-prompt').set('x-api-key', org.apiKey);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ rulesVersion: expect.stringMatching(/^rules-v/), organizationPromptVersion: 1 });
    expect(res.body.organizationPersona).toContain('Gada Electronics');
    expect(res.body.systemPrompt).toContain(res.body.platformPersona);
    expect(res.body.systemPrompt).toContain(res.body.organizationPersona);
    expect(res.body.systemPrompt).toContain('Example Customer');
  });

  it('keeps prompts separate per organization', async () => {
    const acme = await createOrg(app, 'Acme Gadgets');
    const evergreen = await createOrg(app, 'Evergreen Outfitters');

    await request(app)
      .put('/api/v1/organization/system-prompt')
      .set('x-api-key', acme.apiKey)
      .send({ content: 'Acme only prompt' });

    const res = await request(app)
      .get('/api/v1/organization/system-prompt')
      .set('x-api-key', evergreen.apiKey);
    expect(res.body.version).toBe(1);
    expect(res.body.content).not.toContain('Acme');
  });
});

describe('API key lookup cache', () => {
  beforeEach(() => resetTestDb(db));

  it('authenticates repeated requests without querying the database each time', async () => {
    const { organizationsService, clearTenantCache } = await import('../organizations.service.js');
    const { organizationsRepository } = await import('../organizations.repository.js');
    clearTenantCache();
    const org = await createOrg(app, 'Cache Test');
    const lookup = vi.spyOn(organizationsRepository, 'findByApiKeyHash');

    expect(await organizationsService.authenticate(org.apiKey)).toMatchObject({ orgId: org.id });
    expect(await organizationsService.authenticate(org.apiKey)).toMatchObject({ orgId: org.id });
    expect(lookup).toHaveBeenCalledTimes(1);

    // Unknown keys are never cached: each attempt is checked against the database.
    expect(await organizationsService.authenticate('sa_unknown')).toBeNull();
    expect(await organizationsService.authenticate('sa_unknown')).toBeNull();
    expect(lookup).toHaveBeenCalledTimes(3);
  });
});

describe('slugify', () => {
  it('builds URL-safe slugs from names', () => {
    expect(slugify('Acme Gadgets, Inc.')).toBe('acme-gadgets-inc');
    expect(slugify('Café Ünïcode')).toBe('cafe-unicode');
    expect(slugify('!!!')).toBe('org');
  });
});
