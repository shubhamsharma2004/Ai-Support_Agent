import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ConflictError } from '../../errors/index.js';
import { errorHandler, httpLogger, notFoundHandler, requestId } from '../index.js';

function buildApp() {
  const app = express();
  app.use(requestId, httpLogger, express.json());
  app.get('/conflict', () => {
    throw new ConflictError('Email already used', { field: 'email' });
  });
  app.get('/bug', () => {
    throw new Error('secret internal detail');
  });
  // Express 5 forwards rejected promises to the error handler.
  app.get('/async-bug', async () => {
    throw new Error('async secret');
  });
  app.get('/zod', () => {
    z.object({ name: z.string() }).parse({});
  });
  app.post('/echo', (req, res) => {
    res.json(req.body);
  });
  app.use(notFoundHandler, errorHandler);
  return app;
}

describe('errorHandler', () => {
  const app = buildApp();

  it('renders AppErrors with their status, code and details', async () => {
    const res = await request(app).get('/conflict');
    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      error: {
        code: 'CONFLICT',
        message: 'Email already used',
        details: { field: 'email' },
        requestId: res.headers['x-request-id'],
      },
    });
  });

  it('hides internals of unexpected errors behind a generic 500', async () => {
    for (const path of ['/bug', '/async-bug']) {
      const res = await request(app).get(path);
      expect(res.status).toBe(500);
      expect(res.body.error.code).toBe('INTERNAL_ERROR');
      expect(res.body.error.message).toBe('Internal server error');
      expect(JSON.stringify(res.body)).not.toContain('secret');
    }
  });

  it('maps stray ZodErrors to 400 validation errors', async () => {
    const res = await request(app).get('/zod');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details[0].path).toBe('name');
  });

  it('turns malformed JSON into a 400 instead of a 500', async () => {
    const res = await request(app)
      .post('/echo')
      .set('content-type', 'application/json')
      .send('{"broken":');
    expect(res.status).toBe(400);
    expect(res.body.error.message).toBe('Malformed JSON body');
  });

  it('returns a consistent 404 for unknown routes', async () => {
    const res = await request(app).get('/nope');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });
});

describe('requestId', () => {
  const app = buildApp();

  it('echoes a safe caller-supplied request id', async () => {
    const res = await request(app).get('/nope').set('x-request-id', 'trace-123');
    expect(res.headers['x-request-id']).toBe('trace-123');
    expect(res.body.error.requestId).toBe('trace-123');
  });

  it('replaces an unsafe request id with a generated one', async () => {
    for (const unsafe of ['bad id; <script>', 'x'.repeat(500)]) {
      const res = await request(app).get('/nope').set('x-request-id', unsafe);
      expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    }
  });
});
