import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { insertDocumentWithChunks } from '../../../../test/helpers/knowledge.js';
import { resetTestDb, type TestDb } from '../../../../test/helpers/test-db.js';
import type { ToolContext } from '../tools.types.js';

vi.mock('../../../shared/db/client.js', async () => {
  const { createTestDb } = await import('../../../../test/helpers/test-db.js');
  return createTestDb();
});
vi.mock('../../../shared/llm/providers.js', async () => {
  const { FakeEmbedder } = await import('../../../../test/helpers/fake-embedder.js');
  const embedder = new FakeEmbedder();
  return { getQueryEmbedder: () => embedder, getLlmClient: () => undefined };
});

const { db } = (await import('../../../shared/db/client.js')) as unknown as { db: TestDb };
const schema = await import('../../../shared/db/schema.js');
const { toolsService } = await import('../tools.service.js');

const { conversations, customers, knowledgeBases, orders, organizations, tickets, toolExecutions } =
  schema;

let callId = 0;
const call = (name: string, args: unknown) => ({
  id: `call_${++callId}`,
  name,
  arguments: typeof args === 'string' ? args : JSON.stringify(args),
});

describe('tools service', () => {
  let ctx: ToolContext;
  let otherCustomer: string;

  async function seedOrg(slug: string) {
    const [org] = await db
      .insert(organizations)
      .values({ name: slug, slug, apiKeyHash: `h-${slug}`, apiKeyPrefix: 'sa_' })
      .returning();
    const [kb] = await db.insert(knowledgeBases).values({ orgId: org!.id, name: 'Help' }).returning();
    const [alex, sam] = await db
      .insert(customers)
      .values([
        { orgId: org!.id, name: 'Alex Morgan', email: 'alex@example.com' },
        { orgId: org!.id, name: 'Sam Rivera', email: 'sam@example.com' },
      ])
      .returning();
    const [conversation] = await db
      .insert(conversations)
      .values({ orgId: org!.id, customerId: alex!.id })
      .returning();
    return { org: org!, kb: kb!, alex: alex!, sam: sam!, conversation: conversation! };
  }

  const order = (orgId: string, customerId: string, orderNumber: string, totalCents: number) => ({
    orgId,
    customerId,
    orderNumber,
    status: 'shipped' as const,
    totalCents,
    items: [{ sku: 'X', name: 'Smart Watch', quantity: 1, unitPriceCents: totalCents }],
    carrier: 'UPS',
    trackingNumber: '1Z999',
    estimatedDelivery: '2026-12-10',
    placedAt: new Date('2026-12-01T10:00:00Z'),
  });

  beforeEach(async () => {
    await resetTestDb(db);
    const acme = await seedOrg('acme');
    const evergreen = await seedOrg('evergreen');
    ctx = {
      orgId: acme.org.id,
      conversationId: acme.conversation.id,
      customerId: acme.alex.id,
    };
    otherCustomer = acme.sam.id;
    await db.insert(orders).values([
      order(acme.org.id, acme.alex.id, 'ORD-1001', 24900),
      order(acme.org.id, acme.sam.id, 'ORD-2002', 5000),
      // Same order number in another org, for another customer.
      order(evergreen.org.id, evergreen.alex.id, 'ORD-1001', 99900),
    ]);
    await insertDocumentWithChunks(db, {
      orgId: acme.org.id,
      knowledgeBaseId: acme.kb.id,
      filename: 'refund-policy.txt',
      chunks: ['Refunds are accepted within 30 days of delivery.'],
    });
  });

  describe('tool definitions for the LLM', () => {
    it('converts every Zod schema to a JSON-schema function definition', () => {
      const specs = toolsService.specs();
      expect(specs.map((s) => s.function.name)).toEqual([
        'search_knowledge_base',
        'get_customer_details',
        'get_order_status',
        'create_support_ticket',
        'get_ticket_status',
        'escalate_to_human',
      ]);
      const orderTool = specs.find((s) => s.function.name === 'get_order_status')!;
      expect(orderTool.function.parameters).toMatchObject({
        type: 'object',
        properties: { orderNumber: { type: 'string' } },
        required: ['orderNumber'],
      });
      // A tool without arguments sends no parameters block at all.
      expect(specs.find((s) => s.function.name === 'get_customer_details')!.function).not.toHaveProperty(
        'parameters',
      );
    });
  });

  describe('argument validation', () => {
    it('returns a structured error for invalid JSON, wrong arguments and unknown tools', async () => {
      const badJson = await toolsService.execute(call('get_order_status', '{"orderNumber":'), ctx);
      expect(badJson.output).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS' } });

      const missing = await toolsService.execute(call('get_order_status', {}), ctx);
      expect(missing.output).toMatchObject({
        ok: false,
        error: { code: 'INVALID_ARGUMENTS', details: [expect.objectContaining({ path: 'orderNumber' })] },
      });

      const unknown = await toolsService.execute(call('delete_all_orders', {}), ctx);
      expect(unknown.output).toMatchObject({ ok: false, error: { code: 'UNKNOWN_TOOL' } });
    });
  });

  describe('search_knowledge_base', () => {
    it('returns wrapped passages and citations', async () => {
      const result = await toolsService.execute(
        call('search_knowledge_base', { query: 'refunds accepted within days of delivery' }),
        ctx,
      );
      expect(result.ok).toBe(true);
      expect(result.output).toMatchObject({
        ok: true,
        data: { found: true, results: [{ source: 1, document: 'refund-policy.txt' }] },
      });
      const text = (result.output as { data: { results: { text: string }[] } }).data.results[0]!.text;
      expect(text).toMatch(/^<document source="1" name="refund-policy.txt">\nRefunds are accepted/);
      expect(result.citations).toEqual([
        expect.objectContaining({ documentName: 'refund-policy.txt', chunkId: expect.any(String) }),
      ]);
    });

    it('says plainly when nothing relevant was found', async () => {
      const result = await toolsService.execute(
        call('search_knowledge_base', { query: 'quantum zebra telescope' }),
        ctx,
      );
      expect(result.output).toMatchObject({ ok: true, data: { found: false } });
      expect(result.citations).toEqual([]);
    });
  });

  describe('customer and order tools', () => {
    it('get_customer_details always returns the conversation customer', async () => {
      const result = await toolsService.execute(call('get_customer_details', {}), ctx);
      expect(result.output).toMatchObject({
        ok: true,
        data: { name: 'Alex Morgan', orders: [{ orderNumber: 'ORD-1001' }] },
      });
    });

    it('get_order_status returns the formatted order, matching case-insensitively', async () => {
      const result = await toolsService.execute(call('get_order_status', { orderNumber: 'ord-1001' }), ctx);
      expect(result.output).toMatchObject({
        ok: true,
        data: { orderNumber: 'ORD-1001', status: 'shipped', total: '$249.00', trackingNumber: '1Z999' },
      });
    });

    it("can't read another customer's order or another org's order", async () => {
      const otherCustomers = await toolsService.execute(
        call('get_order_status', { orderNumber: 'ORD-2002' }),
        ctx,
      );
      expect(otherCustomers.output).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });

      // ORD-1001 exists in both orgs: the Evergreen one ($999.00) must never be returned.
      const result = await toolsService.execute(call('get_order_status', { orderNumber: 'ORD-1001' }), ctx);
      expect(result.output).toMatchObject({ ok: true, data: { total: '$249.00' } });
      expect(JSON.stringify(result.output)).not.toContain('999.00');
    });
  });

  describe('get_ticket_status', () => {
    it("finds the customer's ticket by its reference, in any common format", async () => {
      const created = await toolsService.execute(
        call('create_support_ticket', { subject: 'Cracked screen', description: 'The watch screen arrived cracked.' }),
        ctx,
      );
      const reference = (created.output as { data: { ticketReference: string } }).data.ticketReference;

      for (const asTyped of [reference, reference.toLowerCase(), reference.replace('TCK-', 'TCK ')]) {
        const result = await toolsService.execute(call('get_ticket_status', { ticketReference: asTyped }), ctx);
        expect(result.output).toMatchObject({
          ok: true,
          data: { tickets: [{ ticketReference: reference, status: 'open', subject: 'Cracked screen', kind: 'support ticket' }] },
        });
      }
    });

    it('lists the most recent tickets when no reference is given', async () => {
      await toolsService.execute(call('escalate_to_human', { reason: 'Customer asked for a person' }), ctx);
      const result = await toolsService.execute(call('get_ticket_status', {}), ctx);
      expect(result.output).toMatchObject({
        ok: true,
        data: { tickets: [{ kind: 'escalation to a human agent', status: 'open' }] },
      });
    });

    it("never shows another customer's ticket, and explains malformed references", async () => {
      const [samTicket] = await db
        .insert(tickets)
        .values({ orgId: ctx.orgId, customerId: otherCustomer, kind: 'support', subject: 'Sam only', description: 'Private' })
        .returning();
      const samReference = `TCK-${samTicket!.id.replace(/-/g, '').slice(0, 8).toUpperCase()}`;

      const result = await toolsService.execute(call('get_ticket_status', { ticketReference: samReference }), ctx);
      expect(result.output).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
      expect(JSON.stringify(result.output)).not.toContain('Sam only');

      const malformed = await toolsService.execute(call('get_ticket_status', { ticketReference: 'ticket 42' }), ctx);
      expect(malformed.output).toMatchObject({ ok: false, error: { code: 'BAD_REQUEST' } });
    });
  });

  describe('idempotent side effects', () => {
    const ticketArgs = {
      subject: 'Cracked screen',
      description: 'Smart Watch from ORD-1001 arrived with a cracked screen.',
    };

    it('creates a ticket once, even when the LLM repeats the call', async () => {
      const first = await toolsService.execute(call('create_support_ticket', ticketArgs), ctx);
      const repeat = await toolsService.execute(
        call('create_support_ticket', { ...ticketArgs, subject: '  cracked SCREEN ' }),
        ctx,
      );

      expect(first).toMatchObject({ ok: true, deduplicated: false });
      expect(repeat).toMatchObject({ ok: true, deduplicated: true });
      expect(repeat.output).toEqual(first.output);
      expect(await db.select().from(tickets)).toHaveLength(1);
      const [execution] = await db.select().from(toolExecutions);
      expect(execution).toMatchObject({ status: 'succeeded', toolName: 'create_support_ticket' });
    });

    it('creates a new ticket in a different conversation', async () => {
      const [otherConversation] = await db
        .insert(conversations)
        .values({ orgId: ctx.orgId, customerId: ctx.customerId })
        .returning();
      await toolsService.execute(call('create_support_ticket', ticketArgs), ctx);
      await toolsService.execute(call('create_support_ticket', ticketArgs), {
        ...ctx,
        conversationId: otherConversation!.id,
      });
      expect(await db.select().from(tickets)).toHaveLength(2);
    });

    it('lets a failed execution run again', async () => {
      const execution = await db
        .insert(toolExecutions)
        .values({
          orgId: ctx.orgId,
          conversationId: ctx.conversationId,
          toolName: 'create_support_ticket',
          idempotencyKey: (await import('../tools.idempotency.js')).idempotencyKey(
            ctx.conversationId,
            'create_support_ticket',
            { subject: ticketArgs.subject, description: ticketArgs.description },
          ),
          args: ticketArgs,
          status: 'failed',
        })
        .returning();

      const result = await toolsService.execute(call('create_support_ticket', ticketArgs), ctx);
      expect(result).toMatchObject({ ok: true, deduplicated: false });
      const [row] = await db
        .select()
        .from(toolExecutions)
        .where(eq(toolExecutions.id, execution[0]!.id));
      expect(row?.status).toBe('succeeded');
    });

    it('escalates once per conversation and flags the escalation', async () => {
      const first = await toolsService.execute(
        call('escalate_to_human', { reason: 'Customer asked for a person' }),
        ctx,
      );
      // Different wording = different key, but the conversation is already escalated.
      const second = await toolsService.execute(
        call('escalate_to_human', { reason: 'Customer is upset and wants a manager' }),
        ctx,
      );

      expect(first).toMatchObject({ ok: true, escalated: true });
      expect(second.output).toMatchObject({ ok: true, data: { alreadyEscalated: true } });
      const rows = await db.select().from(tickets);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ kind: 'escalation', priority: 'high', conversationId: ctx.conversationId });
    });
  });
});
