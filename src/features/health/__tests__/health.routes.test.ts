import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Replace real infrastructure with controllable fakes: these tests check the
// HTTP contract, not whether Postgres/Redis happen to be running.
vi.mock('../../../shared/db/client.js', () => ({
  pingDb: vi.fn(),
  closeDb: vi.fn(),
}));
vi.mock('../../../shared/redis/redis.js', () => ({
  redis: {},
  pingRedis: vi.fn(),
  closeRedis: vi.fn(),
}));

const { createApp } = await import('../../../app.js');
const { pingDb } = await import('../../../shared/db/client.js');
const { pingRedis } = await import('../../../shared/redis/redis.js');

describe('health routes', () => {
  const app = createApp();

  beforeEach(() => {
    vi.mocked(pingDb).mockResolvedValue(undefined);
    vi.mocked(pingRedis).mockResolvedValue(undefined);
  });

  it('GET /health reports liveness without touching dependencies', async () => {
    vi.mocked(pingDb).mockRejectedValue(new Error('db down'));
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(pingDb).not.toHaveBeenCalled();
  });

  it('GET /health/ready returns 200 when all dependencies are up', async () => {
    const res = await request(app).get('/health/ready');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.checks.database.status).toBe('up');
    expect(res.body.checks.redis.status).toBe('up');
  });

  it('GET /health/ready returns 503 and hides the reason when a dependency is down', async () => {
    vi.mocked(pingDb).mockRejectedValue(new Error('connect ECONNREFUSED 127.0.0.1:5432'));
    const res = await request(app).get('/health/ready');
    expect(res.status).toBe(503);
    expect(res.body.status).toBe('unavailable');
    expect(res.body.checks.database.status).toBe('down');
    expect(res.body.checks.redis.status).toBe('up');
    expect(JSON.stringify(res.body)).not.toContain('ECONNREFUSED');
  });

  it('sets security headers and hides the framework', async () => {
    const res = await request(app).get('/health');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });
});
