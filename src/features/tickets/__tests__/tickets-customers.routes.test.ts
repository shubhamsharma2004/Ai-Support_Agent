import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createOrg, type TestOrg } from '../../../../test/helpers/api.js';
import { resetTestDb, type TestDb } from '../../../../test/helpers/test-db.js';

vi.mock('../../../shared/db/client.js', async () => {
  const { createTestDb } = await import('../../../../test/helpers/test-db.js');
  return createTestDb();
});

const { createApp } = await import('../../../app.js');
const { db } = (await import('../../../shared/db/client.js')) as unknown as { db: TestDb };
const { conversations, customers, orders, tickets } = await import('../../../shared/db/schema.js');

const app = createApp();

describe('customers and tickets API', () => {
  let acme: TestOrg;
  let evergreen: TestOrg;
  let customerId: string;
  let ticketId: string;

  beforeEach(async () => {
    await resetTestDb(db);
    acme = await createOrg(app, 'Acme Gadgets');
    evergreen = await createOrg(app, 'Evergreen Outfitters');
    const [customer] = await db
      .insert(customers)
      .values({ orgId: acme.id, name: 'Alex Morgan', email: 'Alex.Morgan@example.com' })
      .returning();
    customerId = customer!.id;
    await db.insert(orders).values({
      orgId: acme.id,
      customerId,
      orderNumber: 'ORD-1001',
      status: 'delivered',
      totalCents: 12999,
      items: [],
      placedAt: new Date(),
    });
    const [ticket] = await db
      .insert(tickets)
      .values({ orgId: acme.id, customerId, kind: 'support', subject: 'Broken', description: 'It broke' })
      .returning();
    ticketId = ticket!.id;
  });

  it('lists customers, finds one by email and returns its orders', async () => {
    const auth = { 'x-api-key': acme.apiKey };
    const list = await request(app).get('/api/v1/customers').set(auth);
    expect(list.body.items).toHaveLength(1);

    const byEmail = await request(app).get('/api/v1/customers?email=alex.morgan@example.com').set(auth);
    expect(byEmail.body.items[0].id).toBe(customerId);

    const detail = await request(app).get(`/api/v1/customers/${customerId}`).set(auth);
    expect(detail.body.orders).toEqual([expect.objectContaining({ orderNumber: 'ORD-1001' })]);
  });

  it('adds customers (email normalized, duplicates rejected)', async () => {
    const auth = { 'x-api-key': acme.apiKey };
    const created = await request(app)
      .post('/api/v1/customers')
      .set(auth)
      .send({ name: 'Rohan Mehta', email: 'Rohan.Mehta@Example.com', phone: '+91-98200-00001' });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ name: 'Rohan Mehta', email: 'rohan.mehta@example.com' });

    const duplicate = await request(app)
      .post('/api/v1/customers')
      .set(auth)
      .send({ name: 'Someone Else', email: 'ROHAN.MEHTA@example.com' });
    expect(duplicate.status).toBe(409);

    expect((await request(app).post('/api/v1/customers').set(auth).send({ name: 'X', email: 'not-an-email' })).status).toBe(400);
  });

  it('adds orders with a computed total, and the order tool can find them', async () => {
    const auth = { 'x-api-key': acme.apiKey };
    const res = await request(app)
      .post(`/api/v1/customers/${customerId}/orders`)
      .set(auth)
      .send({
        orderNumber: 'ge-5001',
        status: 'shipped',
        currency: 'inr',
        items: [
          { name: 'Smart TV 55 inch', quantity: 1, unitPriceCents: 4_299_900 },
          { name: 'Wall mount', quantity: 2, unitPriceCents: 99_900 },
        ],
        carrier: 'Delhivery',
        estimatedDelivery: '2026-12-20',
      });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ orderNumber: 'GE-5001', currency: 'INR', totalCents: 4_499_700 });

    const duplicate = await request(app)
      .post(`/api/v1/customers/${customerId}/orders`)
      .set(auth)
      .send({ orderNumber: 'GE-5001', items: [{ name: 'Cable', quantity: 1, unitPriceCents: 100 }] });
    expect(duplicate.status).toBe(409);

    const { toolsService } = await import('../../tools/tools.service.js');
    const [conversation] = await db
      .insert(conversations)
      .values({ orgId: acme.id, customerId })
      .returning();
    const lookup = await toolsService.execute(
      { id: 'c1', name: 'get_order_status', arguments: '{"orderNumber":"GE-5001"}' },
      { orgId: acme.id, conversationId: conversation!.id, customerId },
    );
    expect(lookup.output).toMatchObject({ ok: true, data: { status: 'shipped', total: '₹44,997.00', carrier: 'Delhivery' } });
  });

  it("can't add orders to another org's customer", async () => {
    const res = await request(app)
      .post(`/api/v1/customers/${customerId}/orders`)
      .set('x-api-key', evergreen.apiKey)
      .send({ orderNumber: 'EV-1', items: [{ name: 'Jacket', quantity: 1, unitPriceCents: 100 }] });
    expect(res.status).toBe(404);
  });

  it('lists tickets and updates their status', async () => {
    const auth = { 'x-api-key': acme.apiKey };
    const list = await request(app).get('/api/v1/tickets?kind=support&status=open').set(auth);
    expect(list.body.items.map((t: { id: string }) => t.id)).toEqual([ticketId]);

    const updated = await request(app)
      .patch(`/api/v1/tickets/${ticketId}`)
      .set(auth)
      .send({ status: 'resolved' });
    expect(updated.body.status).toBe('resolved');

    const invalid = await request(app).patch(`/api/v1/tickets/${ticketId}`).set(auth).send({ status: 'done' });
    expect(invalid.status).toBe(400);
  });

  it('deletes a ticket, only within the same org', async () => {
    expect((await request(app).delete(`/api/v1/tickets/${ticketId}`).set('x-api-key', evergreen.apiKey)).status).toBe(404);

    const res = await request(app).delete(`/api/v1/tickets/${ticketId}`).set('x-api-key', acme.apiKey);
    expect(res.status).toBe(204);
    expect((await request(app).get(`/api/v1/tickets/${ticketId}`).set('x-api-key', acme.apiKey)).status).toBe(404);
  });

  it("hides one org's customers and tickets from another", async () => {
    const auth = { 'x-api-key': evergreen.apiKey };
    expect((await request(app).get('/api/v1/customers').set(auth)).body.items).toEqual([]);
    expect((await request(app).get(`/api/v1/customers/${customerId}`).set(auth)).status).toBe(404);
    expect((await request(app).get('/api/v1/tickets').set(auth)).body.items).toEqual([]);
    expect(
      (await request(app).patch(`/api/v1/tickets/${ticketId}`).set(auth).send({ status: 'closed' })).status,
    ).toBe(404);
  });

  it('lists the tool definitions the LLM receives', async () => {
    const res = await request(app).get('/api/v1/tools').set('x-api-key', acme.apiKey);
    expect(res.body.items.find((t: { name: string }) => t.name === 'create_support_ticket')).toMatchObject({
      idempotent: true,
      parameters: { type: 'object' },
    });
  });
});
