import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { MemoryRateLimitStore } from '../../test/helpers/memory-rate-limit-store.js';

vi.mock('../shared/db/client.js', () => ({ db: {}, pingDb: vi.fn(), closeDb: vi.fn() }));

const { createApp } = await import('../app.js');
const app = createApp({ rateLimitStore: new MemoryRateLimitStore() });

describe('web console hosting', () => {
  it('serves the console at / with a script-restricting content security policy', async () => {
    const res = await request(app).get('/');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/html/);
    expect(res.text).toContain('<title>Support Console</title>');
    // Only same-origin scripts may run: the console has no inline scripts or event attributes.
    expect(res.headers['content-security-policy']).toMatch(/script-src 'self'/);
  });

  it('serves the logo/favicon and links it from the console and the API docs', async () => {
    const icon = await request(app).get('/favicon.svg');
    expect(icon.status).toBe(200);
    expect(icon.headers['content-type']).toMatch(/image\/svg\+xml/);
    expect((await request(app).get('/')).text).toContain('<link rel="icon" href="favicon.svg"');
    expect((await request(app).get('/docs/')).text).toContain('/favicon.svg');
  });

  it('serves its script and stylesheet', async () => {
    const script = await request(app).get('/app.js');
    expect(script.status).toBe(200);
    expect(script.headers['content-type']).toMatch(/javascript/);
    expect((await request(app).get('/styles.css')).headers['content-type']).toMatch(/text\/css/);
  });

  it('leaves API errors untouched', async () => {
    const res = await request(app).get('/api/v1/customers');
    expect(res.status).toBe(401); // tenant routes still require a key
    const unknown = await request(app).get('/definitely-not-a-file');
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe('NOT_FOUND');
  });
});
