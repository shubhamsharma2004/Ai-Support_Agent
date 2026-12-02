import OpenAI from 'openai';
import { describe, expect, it, vi } from 'vitest';
import { UpstreamError } from '../../errors/index.js';
import { FallbackLlmClient, type ChatProvider } from '../chat.js';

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
