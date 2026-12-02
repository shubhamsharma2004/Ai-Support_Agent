import { eq } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createOrg, type TestOrg } from '../../../../test/helpers/api.js';
import { insertDocumentWithChunks } from '../../../../test/helpers/knowledge.js';
import { MemoryRateLimitStore } from '../../../../test/helpers/memory-rate-limit-store.js';
import {
  alwaysReply,
  ScriptedLlm,
  replyStep,
  toolCallStep,
} from '../../../../test/helpers/scripted-llm.js';
import { resetTestDb, type TestDb } from '../../../../test/helpers/test-db.js';
import { UpstreamError } from '../../../shared/errors/index.js';
import type { LlmClient } from '../../../shared/llm/chat.js';

vi.mock('../../../shared/db/client.js', async () => {
  const { createTestDb } = await import('../../../../test/helpers/test-db.js');
  return createTestDb();
});
// The LLM is a scripted fake each test sets; query embeddings use the deterministic fake.
const llmHolder = vi.hoisted(() => ({ current: undefined as LlmClient | undefined }));
vi.mock('../../../shared/llm/providers.js', async () => {
  const { FakeEmbedder } = await import('../../../../test/helpers/fake-embedder.js');
  const embedder = new FakeEmbedder();
  return {
    getQueryEmbedder: () => embedder,
    getLlmClient: () => {
      if (!llmHolder.current) throw new Error('test did not set an LLM');
      return llmHolder.current;
    },
  };
});

const { createApp } = await import('../../../app.js');
const { db } = (await import('../../../shared/db/client.js')) as unknown as { db: TestDb };
const { customers, knowledgeBases, tickets, conversationSummaries } = await import(
  '../../../shared/db/schema.js'
);

const rateLimitStore = new MemoryRateLimitStore();
const app = createApp({ rateLimitStore });

describe('conversations and chat API', () => {
  let acme: TestOrg;
  let evergreen: TestOrg;
  let customerId: string;

  const as = (org: TestOrg) => ({ 'x-api-key': org.apiKey });
  const startConversation = async (org = acme, customer = customerId) =>
    (await request(app).post('/api/v1/conversations').set(as(org)).send({ customerId: customer })).body
      .id as string;
  const send = (conversationId: string, message: string, org = acme) =>
    request(app)
      .post(`/api/v1/conversations/${conversationId}/messages`)
      .set(as(org))
      .send({ message });

  beforeEach(async () => {
    await resetTestDb(db);
    rateLimitStore.reset();
    acme = await createOrg(app, 'Acme Gadgets');
    evergreen = await createOrg(app, 'Evergreen Outfitters');
    const [customer] = await db
      .insert(customers)
      .values({ orgId: acme.id, name: 'Alex Morgan', email: 'alex@example.com' })
      .returning();
    customerId = customer!.id;
    const [kb] = await db.insert(knowledgeBases).values({ orgId: acme.id, name: 'Help' }).returning();
    await insertDocumentWithChunks(db, {
      orgId: acme.id,
      knowledgeBaseId: kb!.id,
      filename: 'refund-policy.txt',
      chunks: ['Refunds are accepted within 30 days of delivery.'],
    });
  });

  it('creates conversations only for customers of the same org', async () => {
    const ok = await request(app).post('/api/v1/conversations').set(as(acme)).send({ customerId });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ customerId, status: 'open', title: null });

    const otherOrg = await request(app).post('/api/v1/conversations').set(as(evergreen)).send({ customerId });
    expect(otherOrg.status).toBe(404);
  });

  it('runs a chat turn: tool call, grounded answer, citations, stored history', async () => {
    const llm = new ScriptedLlm([
      toolCallStep('search_knowledge_base', { query: 'refunds accepted within days of delivery' }),
      replyStep('You can get a refund within 30 days of delivery (source: refund-policy.txt).'),
    ]);
    llmHolder.current = llm;
    const conversationId = await startConversation();

    const res = await send(conversationId, 'How long do I have to get a refund?');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      conversationId,
      reply: 'You can get a refund within 30 days of delivery (source: refund-policy.txt).',
      toolsUsed: [{ name: 'search_knowledge_base', ok: true, deduplicated: false }],
      usage: { promptTokens: 200, completionTokens: 40, totalTokens: 240 },
      escalated: false,
      conversationStatus: 'open',
    });
    expect(res.body.citations).toEqual([
      expect.objectContaining({ documentName: 'refund-policy.txt', chunkId: expect.any(String) }),
    ]);
    // The tool result the model saw contained the real document text, wrapped as data.
    const toolMessage = llm.requests[1]!.messages.at(-1)!;
    expect(String(toolMessage.content)).toContain('Refunds are accepted within 30 days of delivery.');
    expect(String(toolMessage.content)).toContain('<document source=\\"1\\"');

    const stored = await request(app).get(`/api/v1/conversations/${conversationId}`).set(as(acme));
    expect(stored.body.title).toBe('How long do I have to get a refund?');
    expect(stored.body.messages.map((m: { role: string }) => m.role)).toEqual([
      'user',
      'assistant',
      'tool',
      'assistant',
    ]);
    expect(stored.body.messages[3]).toMatchObject({
      id: res.body.messageId,
      promptVersion: 1,
      usage: { totalTokens: 120 },
      model: 'scripted-model',
    });
  });

  it('sends earlier turns (including tool calls) as memory on the next turn', async () => {
    const llm = new ScriptedLlm([
      toolCallStep('get_customer_details', {}, 'call_first'),
      replyStep('Hi Alex, you have no orders yet.'),
      replyStep('You are welcome!'),
    ]);
    llmHolder.current = llm;
    const conversationId = await startConversation();

    await send(conversationId, 'Do I have any orders?');
    await send(conversationId, 'Thanks!');

    const history = llm.requests[2]!.messages.slice(1); // skip the system prompt
    expect(history.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant', 'user']);
    expect(history[1]).toMatchObject({ tool_calls: [{ id: 'call_first' }] });
    expect(history[2]).toMatchObject({ tool_call_id: 'call_first' });
  });

  it('marks the conversation escalated and creates one escalation ticket', async () => {
    llmHolder.current = new ScriptedLlm([
      toolCallStep('escalate_to_human', { reason: 'Customer asked for a person' }),
      replyStep('I have asked a human agent to take over. They will follow up soon.'),
    ]);
    const conversationId = await startConversation();

    const res = await send(conversationId, 'I want to talk to a real person');

    expect(res.body).toMatchObject({ escalated: true, conversationStatus: 'escalated' });
    const rows = await db.select().from(tickets).where(eq(tickets.conversationId, conversationId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'escalation', customerId });
  });

  it('stores nothing when the LLM is unavailable, so the client can retry', async () => {
    llmHolder.current = {
      complete: () => Promise.reject(new UpstreamError('The AI model is temporarily unavailable')),
    };
    const conversationId = await startConversation();

    const res = await send(conversationId, 'Hello?');
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('UPSTREAM_ERROR');

    const stored = await request(app).get(`/api/v1/conversations/${conversationId}`).set(as(acme));
    expect(stored.body.messages).toEqual([]);
  });

  it('refuses messages to a closed conversation', async () => {
    const conversationId = await startConversation();
    await request(app)
      .patch(`/api/v1/conversations/${conversationId}`)
      .set(as(acme))
      .send({ status: 'closed' });
    expect((await send(conversationId, 'Hello')).status).toBe(409);
  });

  it('validates message length', async () => {
    const conversationId = await startConversation();
    expect((await send(conversationId, '   ')).status).toBe(400);
    expect((await send(conversationId, 'x'.repeat(4_001))).status).toBe(400);
  });

  it('rate-limits chat messages per conversation', async () => {
    llmHolder.current = alwaysReply('ok');
    const conversationId = await startConversation();

    for (let i = 0; i < 10; i++) expect((await send(conversationId, `message ${i}`)).status).toBe(200);
    const blocked = await send(conversationId, 'one too many');
    expect(blocked.status).toBe(429);
    expect(blocked.headers['retry-after']).toBeDefined();

    // Another conversation of the same org is not affected.
    const other = await startConversation();
    expect((await send(other, 'hello')).status).toBe(200);
  });

  it('reports token usage per org', async () => {
    llmHolder.current = new ScriptedLlm([replyStep('Hello!'), replyStep('Bye!')]);
    const conversationId = await startConversation();
    await send(conversationId, 'Hi');
    await send(conversationId, 'Bye');

    const res = await request(app).get('/api/v1/usage').set(as(acme));
    expect(res.status).toBe(200);
    expect(res.body.totals).toEqual({ llmCalls: 2, promptTokens: 200, completionTokens: 40, totalTokens: 240 });
    expect(res.body.byModel).toEqual([expect.objectContaining({ model: 'scripted-model', llmCalls: 2 })]);
    expect(res.body.byDay).toHaveLength(1);

    const otherOrg = await request(app).get('/api/v1/usage').set(as(evergreen));
    expect(otherOrg.body.totals.llmCalls).toBe(0);
  });

  it('deletes a conversation and its messages but keeps its tickets', async () => {
    llmHolder.current = new ScriptedLlm([
      toolCallStep('escalate_to_human', { reason: 'Customer asked for a person' }),
      replyStep('A human agent will follow up.'),
    ]);
    const conversationId = await startConversation();
    await send(conversationId, 'I want a human');

    expect((await request(app).delete(`/api/v1/conversations/${conversationId}`).set(as(evergreen))).status).toBe(404);

    const res = await request(app).delete(`/api/v1/conversations/${conversationId}`).set(as(acme));
    expect(res.status).toBe(204);
    expect((await request(app).get(`/api/v1/conversations/${conversationId}`).set(as(acme))).status).toBe(404);

    const { messages } = await import('../../../shared/db/schema.js');
    expect(await db.select().from(messages).where(eq(messages.conversationId, conversationId))).toEqual([]);
    const [ticket] = await db.select().from(tickets);
    expect(ticket).toMatchObject({ kind: 'escalation', conversationId: null, customerId });
  });

  it("doesn't let another org read or write a conversation", async () => {
    llmHolder.current = new ScriptedLlm([replyStep('Hi!')]);
    const conversationId = await startConversation();
    await send(conversationId, 'My secret question');

    expect((await request(app).get(`/api/v1/conversations/${conversationId}`).set(as(evergreen))).status).toBe(404);
    expect((await send(conversationId, 'hijack', evergreen)).status).toBe(404);
    expect((await request(app).get('/api/v1/conversations').set(as(evergreen))).body.items).toEqual([]);
  });

  describe('streaming (Server-Sent Events)', () => {
    /** Parses an SSE body into [event, data] pairs. */
    const parseEvents = (body: string) =>
      body
        .trim()
        .split('\n\n')
        .map((block) => {
          const [eventLine, dataLine] = block.split('\n');
          return [eventLine!.replace('event: ', ''), JSON.parse(dataLine!.replace('data: ', ''))] as const;
        });
    const stream = (conversationId: string, message: string) =>
      request(app)
        .post(`/api/v1/conversations/${conversationId}/messages/stream`)
        .set(as(acme))
        .send({ message })
        .buffer(true)
        .parse((res, done) => {
          let text = '';
          res.on('data', (chunk: Buffer) => (text += chunk.toString()));
          res.on('end', () => done(null, text));
        });

    it('streams tool progress, text pieces and the final reply', async () => {
      const scripted = new ScriptedLlm([
        toolCallStep('search_knowledge_base', { query: 'refunds accepted within days of delivery' }),
      ]);
      // First call from the script; the answer is streamed in two pieces.
      llmHolder.current = {
        complete: (req) => scripted.complete(req),
        stream: async (req, onText) => {
          if (scripted.remaining > 0) return scripted.complete(req);
          onText('You have 30 days ');
          onText('to ask for a refund.');
          return {
            content: 'You have 30 days to ask for a refund.',
            toolCalls: [],
            usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
            model: 'stream-model',
            provider: 'primary',
            finishReason: 'stop',
          };
        },
      };
      const conversationId = await startConversation();

      const res = await stream(conversationId, 'How long do refunds take?');

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/text\/event-stream/);
      const events = parseEvents(res.body as string);
      expect(events.map(([event]) => event)).toEqual(['tool_call', 'tool_result', 'delta', 'delta', 'done']);
      expect(events[0]![1]).toEqual({ name: 'search_knowledge_base' });
      expect(events[1]![1]).toEqual({ name: 'search_knowledge_base', ok: true });
      expect(events[4]![1]).toMatchObject({
        reply: 'You have 30 days to ask for a refund.',
        citations: [expect.objectContaining({ documentName: 'refund-policy.txt' })],
      });

      // The streamed turn is stored like any other.
      const stored = await request(app).get(`/api/v1/conversations/${conversationId}`).set(as(acme));
      expect(stored.body.messages).toHaveLength(4);
    });

    it('sends the reply as one piece when the LLM client cannot stream', async () => {
      llmHolder.current = new ScriptedLlm([replyStep('Hello Alex!')]);
      const conversationId = await startConversation();

      const events = parseEvents((await stream(conversationId, 'Hi')).body as string);
      expect(events).toEqual([
        ['delta', { text: 'Hello Alex!' }],
        ['done', expect.objectContaining({ reply: 'Hello Alex!' })],
      ]);
    });

    it('reports a failure as an error event once the stream has started', async () => {
      llmHolder.current = {
        complete: () => Promise.reject(new UpstreamError('The AI model is temporarily unavailable')),
      };
      const conversationId = await startConversation();

      const events = parseEvents((await stream(conversationId, 'Hi')).body as string);
      expect(events).toEqual([
        ['error', { code: 'UPSTREAM_ERROR', message: 'The AI model is temporarily unavailable' }],
      ]);
    });

    it('answers with a normal JSON 404 before streaming for an unknown conversation', async () => {
      const res = await request(app)
        .post('/api/v1/conversations/6f1c1b2e-6a1e-4c55-9d43-2a3c8d6f0b11/messages/stream')
        .set(as(acme))
        .send({ message: 'Hi' });
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
    });
  });

  describe('memory summarization', () => {
    it('folds older messages into a summary once the history passes the trigger', async () => {
      const { createConversationsService } = await import('../conversations.service.js');
      const { createAgent } = await import('../../agent/agent.service.js');
      const { toolsService } = await import('../../tools/tools.service.js');

      // Every call answers "ok"; summarization calls are recognised by their prompt.
      const requests: string[] = [];
      const llm: LlmClient = {
        complete: async (req) => {
          const isSummary = String(req.messages[0]?.content).startsWith('You maintain the memory');
          requests.push(isSummary ? 'summary' : 'chat');
          return {
            content: isSummary ? 'Alex asked several questions about orders.' : 'ok',
            toolCalls: [],
            usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
            model: 'm',
            provider: 'primary',
            finishReason: 'stop',
          };
        },
      };
      const service = createConversationsService({
        agent: createAgent({ getLlm: () => llm, tools: toolsService }),
        getLlm: () => llm,
        memoryWindow: 2,
        summaryTrigger: 4,
      });
      const conversationId = await startConversation();

      // Each turn stores 2 messages (user + reply). After 3 turns there are 6 > 4.
      for (let i = 1; i <= 4; i++) await service.sendMessage(acme.id, conversationId, `question ${i}`);

      expect(requests).toEqual(['chat', 'chat', 'chat', 'summary', 'chat']);
      const summaries = await db.select().from(conversationSummaries);
      expect(summaries).toHaveLength(1);
      expect(summaries[0]).toMatchObject({ summary: 'Alex asked several questions about orders.', messageCount: 4 });

      const details = await service.get(acme.id, conversationId);
      expect(details.summary).toBe('Alex asked several questions about orders.');
      expect(details.messages).toHaveLength(8); // the full history is still stored
    });
  });
});
