import OpenAI from 'openai';
import { describe, expect, it, vi } from 'vitest';
import { UpstreamError } from '../../errors/index.js';
import { FallbackLlmClient, toApiToolCall, type ChatProvider } from '../chat.js';

type Reply = () => Response;

const completion = (message: Record<string, unknown>, model = 'test-model') => () =>
  Response.json({
    id: 'chatcmpl-1',
    object: 'chat.completion',
    created: 0,
    model,
    choices: [{ index: 0, message: { role: 'assistant', ...message }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 },
  });

const failure = (status: number) => () =>
  Response.json({ error: { message: 'nope' } }, { status, headers: { 'retry-after': '0' } });

function provider(name: string, replies: Reply[]): ChatProvider & { requests: unknown[] } {
  const requests: unknown[] = [];
  const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    requests.push(JSON.parse(String(init?.body)));
    const reply = replies.length > 1 ? replies.shift()! : replies[0]!;
    return reply();
  });
  return {
    name,
    model: `${name}-model`,
    client: new OpenAI({
      apiKey: 'k',
      baseURL: `http://${name}.test/v1`,
      maxRetries: 0,
      fetch: fetchMock as unknown as typeof fetch,
    }),
    requests,
  };
}

const noSleep = () => Promise.resolve();
const request = { messages: [{ role: 'user' as const, content: 'hi' }] };

describe('FallbackLlmClient', () => {
  it('returns content, usage and the provider that answered', async () => {
    const primary = provider('primary', [completion({ content: 'Hello!' })]);
    const client = new FallbackLlmClient([primary], undefined, noSleep);

    const result = await client.complete(request);
    expect(result).toMatchObject({
      content: 'Hello!',
      toolCalls: [],
      provider: 'primary',
      usage: { promptTokens: 12, completionTokens: 5, totalTokens: 17 },
    });
  });

  it('maps tool calls from the response', async () => {
    const primary = provider('primary', [
      completion({
        content: null,
        tool_calls: [
          {
            id: 'call_1',
            type: 'function',
            function: { name: 'get_order_status', arguments: '{"orderNumber":"ORD-1001"}' },
          },
        ],
      }),
    ]);
    const client = new FallbackLlmClient([primary], undefined, noSleep);

    const result = await client.complete({
      ...request,
      tools: [{ type: 'function', function: { name: 'get_order_status', parameters: {} } }],
    });
    expect(result.toolCalls).toEqual([
      { id: 'call_1', name: 'get_order_status', arguments: '{"orderNumber":"ORD-1001"}' },
    ]);
    expect(primary.requests[0]).toMatchObject({ tool_choice: 'auto' });
  });

  it('keeps provider extra fields on tool calls (Gemini thought signatures) for replay', async () => {
    const signature = { google: { thought_signature: 'sig-123' } };
    const primary = provider('primary', [
      completion({
        content: null,
        tool_calls: [
          {
            id: 'call_1',
            type: 'function',
            function: { name: 'get_order_status', arguments: '{}' },
            extra_content: signature,
          },
        ],
      }),
    ]);
    const client = new FallbackLlmClient([primary], undefined, noSleep);

    const [call] = (await client.complete(request)).toolCalls;
    expect(call).toMatchObject({ id: 'call_1', extra: { extra_content: signature } });
    expect(toApiToolCall(call!)).toEqual({
      extra_content: signature,
      id: 'call_1',
      type: 'function',
      function: { name: 'get_order_status', arguments: '{}' },
    });
  });

  it('retries a rate-limited primary before giving up on it', async () => {
    const primary = provider('primary', [failure(429), completion({ content: 'ok' })]);
    const client = new FallbackLlmClient([primary], undefined, noSleep);

    await expect(client.complete(request)).resolves.toMatchObject({ provider: 'primary' });
    expect(primary.requests).toHaveLength(2);
  });

  it('falls back to the second provider when the primary keeps failing', async () => {
    const primary = provider('primary', [failure(503)]);
    const fallback = provider('fallback', [completion({ content: 'from groq' })]);
    const client = new FallbackLlmClient([primary, fallback], undefined, noSleep);

    const result = await client.complete(request);
    expect(result).toMatchObject({ content: 'from groq', provider: 'fallback' });
    expect(primary.requests).toHaveLength(3); // 1 call + 2 retries
    expect(fallback.requests[0]).toMatchObject({ model: 'fallback-model' });
  });

  it('falls back immediately (no retries) on a non-retryable primary error', async () => {
    const primary = provider('primary', [failure(401)]);
    const fallback = provider('fallback', [completion({ content: 'ok' })]);
    const client = new FallbackLlmClient([primary, fallback], undefined, noSleep);

    await client.complete(request);
    expect(primary.requests).toHaveLength(1);
  });

  describe('streaming', () => {
    const sse = (chunks: object[], { done = true } = {}) => () =>
      new Response(
        chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + (done ? 'data: [DONE]\n\n' : ''),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    const chunk = (delta: object, extra: object = {}) => ({
      id: 'c',
      object: 'chat.completion.chunk',
      created: 0,
      model: 'stream-model',
      choices: [{ index: 0, delta, finish_reason: null }],
      ...extra,
    });

    it('passes text on as it arrives and returns the assembled result', async () => {
      const primary = provider('primary', [
        sse([
          chunk({ role: 'assistant', content: 'Your order ' }),
          chunk({ content: 'has shipped.' }),
          { ...chunk({}), choices: [], usage: { prompt_tokens: 50, completion_tokens: 6, total_tokens: 56 } },
        ]),
      ]);
      const client = new FallbackLlmClient([primary], undefined, noSleep);
      const pieces: string[] = [];

      const result = await client.stream(request, (text) => pieces.push(text));

      expect(pieces).toEqual(['Your order ', 'has shipped.']);
      expect(result).toMatchObject({
        content: 'Your order has shipped.',
        model: 'stream-model',
        usage: { promptTokens: 50, completionTokens: 6, totalTokens: 56 },
      });
      expect(primary.requests[0]).toMatchObject({ stream: true });
    });

    it('assembles tool calls that arrive in fragments', async () => {
      const primary = provider('primary', [
        sse([
          chunk({ tool_calls: [{ index: 0, id: 'call_9', type: 'function', function: { name: 'get_order_status', arguments: '' } }] }),
          chunk({ tool_calls: [{ index: 0, function: { arguments: '{"orderNumber":' } }] }),
          chunk({ tool_calls: [{ index: 0, function: { arguments: '"ORD-1001"}' } }] }),
        ]),
      ]);
      const client = new FallbackLlmClient([primary], undefined, noSleep);

      const result = await client.stream(request, () => {});
      expect(result.toolCalls).toEqual([
        { id: 'call_9', name: 'get_order_status', arguments: '{"orderNumber":"ORD-1001"}' },
      ]);
      // This provider sent no usage while streaming, so it is estimated rather than zero.
      expect(result.usage.totalTokens).toBeGreaterThan(0);
    });

    it('falls back before any text was sent, but not after', async () => {
      const fallbackBeforeText = new FallbackLlmClient(
        [provider('primary', [failure(503)]), provider('fallback', [sse([chunk({ content: 'hi' })])])],
        undefined,
        noSleep,
      );
      await expect(fallbackBeforeText.stream(request, () => {})).resolves.toMatchObject({
        provider: 'fallback',
      });

      // The primary sends some text, then the stream breaks off (no [DONE], invalid JSON).
      const broken = () =>
        new Response(`data: ${JSON.stringify(chunk({ content: 'Partial' }))}\n\ndata: {oops\n\n`, {
          headers: { 'content-type': 'text/event-stream' },
        });
      const fallback = provider('fallback', [sse([chunk({ content: 'other answer' })])]);
      const midStream = new FallbackLlmClient([provider('primary', [broken]), fallback], undefined, noSleep);
      await expect(midStream.stream(request, () => {})).rejects.toBeInstanceOf(UpstreamError);
      expect(fallback.requests).toHaveLength(0);
    });
  });

  it('throws a safe 502 when every provider fails', async () => {
    const client = new FallbackLlmClient(
      [provider('primary', [failure(500)]), provider('fallback', [failure(429)])],
      undefined,
      noSleep,
    );
    const err = await client.complete(request).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UpstreamError);
    expect((err as UpstreamError).statusCode).toBe(502);
    expect((err as Error).message).not.toContain('nope');
  });
});
