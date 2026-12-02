import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { MemoryRateLimitStore } from '../../../../test/helpers/memory-rate-limit-store.js';
import { errorHandler, httpLogger, rateLimit, requestId } from '../index.js';

function buildApp(store: MemoryRateLimitStore) {
  const app = express();
  app.use(requestId, httpLogger);
  app.get(
    '/chat/:id',
    rateLimit({ store, name: 'test', limit: 2, windowSeconds: 60, key: (req) => String(req.params.id) }),
    (_req, res) => {
      res.json({ ok: true });
    },
  );
  app.use(errorHandler);
  return app;
}

describe('rateLimit', () => {
  it('allows requests up to the limit, then answers 429 with Retry-After', async () => {
    const app = buildApp(new MemoryRateLimitStore());

    const first = await request(app).get('/chat/a');
    expect(first.status).toBe(200);
    expect(first.headers['ratelimit-limit']).toBe('2');
    expect(first.headers['ratelimit-remaining']).toBe('1');

    expect((await request(app).get('/chat/a')).status).toBe(200);

    const blocked = await request(app).get('/chat/a');
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
    expect(blocked.headers['retry-after']).toBe('60');
  });

  it('counts each key separately', async () => {
    const app = buildApp(new MemoryRateLimitStore());
    await request(app).get('/chat/a');
    await request(app).get('/chat/a');
    expect((await request(app).get('/chat/b')).status).toBe(200);
  });

  it('fails open when the store is unavailable', async () => {
    const store = new MemoryRateLimitStore();
    store.down = true;
    const app = buildApp(store);
    for (let i = 0; i < 5; i++) expect((await request(app).get('/chat/a')).status).toBe(200);
  });
});
