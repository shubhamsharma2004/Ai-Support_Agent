import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createOrg, TEST_ADMIN_KEY } from '../../../test/helpers/api.js';
import { MemoryRateLimitStore } from '../../../test/helpers/memory-rate-limit-store.js';

vi.mock('../../shared/db/client.js', async () => {
  const { createTestDb } = await import('../../../test/helpers/test-db.js');
  return createTestDb();
});
vi.mock('../../shared/redis/redis.js', () => ({
  redis: {},
  pingRedis: vi.fn().mockResolvedValue(undefined),
  closeRedis: vi.fn(),
}));

const { createApp } = await import('../../app.js');
const { API_CATALOG } = await import('../api-catalog.js');
const { buildOpenApiDocument } = await import('../openapi.js');

const app = createApp({ rateLimitStore: new MemoryRateLimitStore() });
const SOME_ID = '6f1c1b2e-6a1e-4c55-9d43-2a3c8d6f0b11';

describe('API documentation', () => {
  it('serves the OpenAPI document and the Swagger UI', async () => {
    const json = await request(app).get('/docs/openapi.json');
    expect(json.status).toBe(200);
    expect(json.body.openapi).toBe('3.0.3');
    expect(json.body.paths['/api/v1/knowledge-bases/{kbId}/documents'].post.requestBody.content).toHaveProperty(
      'multipart/form-data',
    );

    const ui = await request(app).get('/docs/');
    expect(ui.status).toBe(200);
    expect(ui.text).toContain('swagger-ui');
  });

  it('documents request bodies from the same Zod schemas the routes use', () => {
    const doc = buildOpenApiDocument();
    const chat = doc.paths['/api/v1/conversations/{conversationId}/messages']!.post as {
      requestBody: { content: { 'application/json': { schema: { properties: object; required: string[] } } } };
      security: object[];
    };
    expect(chat.requestBody.content['application/json'].schema).toMatchObject({
      properties: { message: { type: 'string', maxLength: 4000 } },
      required: ['message'],
    });
    expect(chat.security).toEqual([{ TenantApiKey: [] }]);
  });

  it('docs/API.md has a section for every endpoint', async () => {
    const { readFile } = await import('node:fs/promises');
    const apiMd = await readFile(new URL('../../../docs/API.md', import.meta.url), 'utf8');
    const undocumented = API_CATALOG.filter(
      (e) => !apiMd.includes(`${e.method.toUpperCase()} ${e.path}`),
    ).map((e) => `${e.method.toUpperCase()} ${e.path}`);
    expect(undocumented).toEqual([]);
  });

  it('every documented endpoint really exists (no "Route not found")', async () => {
    const org = await createOrg(app, 'Docs Check');
    for (const endpoint of API_CATALOG) {
      const url = endpoint.path.replace(/:version/, '1').replace(/:\w+/g, SOME_ID);
      let req = request(app)[endpoint.method](url);
      if (endpoint.auth === 'tenant') req = req.set('x-api-key', org.apiKey);
      if (endpoint.auth === 'admin') req = req.set('x-admin-key', TEST_ADMIN_KEY);
      const res = await (['post', 'put', 'patch'].includes(endpoint.method) && !endpoint.upload
        ? req.send({})
        : req);

      expect(
        res.body?.error?.message ?? '',
        `${endpoint.method.toUpperCase()} ${endpoint.path}`,
      ).not.toMatch(/^Route /);
    }
  });
});
