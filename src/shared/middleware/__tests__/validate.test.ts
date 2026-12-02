import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { errorHandler, httpLogger, requestId, validate } from '../index.js';

function buildApp() {
  const app = express();
  app.use(requestId, httpLogger, express.json());
  app.post(
    '/items/:id',
    validate({
      params: z.object({ id: z.uuid() }),
      query: z.object({ limit: z.coerce.number().int().max(50).default(10) }),
      body: z.object({ name: z.string().min(1) }),
    }),
    (req, res) => {
      res.json({ params: req.params, query: req.query, body: req.body });
    },
  );
  app.use(errorHandler);
  return app;
}

const VALID_ID = '6f1c1b2e-6a1e-4c55-9d43-2a3c8d6f0b11';

describe('validate middleware', () => {
  const app = buildApp();

  it('replaces raw input with parsed values (coercion + defaults applied)', async () => {
    const res = await request(app).post(`/items/${VALID_ID}?limit=5`).send({ name: 'Widget' });
    expect(res.status).toBe(200);
    expect(res.body.query).toEqual({ limit: 5 });
    expect(typeof res.body.query.limit).toBe('number');

    const withDefault = await request(app).post(`/items/${VALID_ID}`).send({ name: 'Widget' });
    expect(withDefault.body.query).toEqual({ limit: 10 });
  });

  it('strips unknown body fields', async () => {
    const res = await request(app)
      .post(`/items/${VALID_ID}`)
      .send({ name: 'Widget', isAdmin: true });
    expect(res.body.body).toEqual({ name: 'Widget' });
  });

  it('reports issues from every location in one response', async () => {
    const res = await request(app).post('/items/not-a-uuid?limit=500').send({});
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    const locations = res.body.error.details.map((d: { location: string }) => d.location);
    expect(locations).toEqual(['params', 'query', 'body']);
  });
});
