import OpenAI from 'openai';
import { describe, expect, it, vi } from 'vitest';
import { OpenAICompatibleEmbeddingProvider } from '../embeddings.js';

interface EmbeddingsRequest {
  input: string[];
  dimensions?: number;
}

type Responder = (body: EmbeddingsRequest) => Response;

const DIMS = 4;

/** Vector for a text: [n, n, n, n] where n is the text's number ("t3" -> 3). */
const okResponder: Responder = (body) =>
  Response.json({
    object: 'list',
    model: 'test-embedding-model',
    // Returned in reverse order on purpose: the provider must sort by index.
    data: body.input
      .map((text, index) => ({
        object: 'embedding',
        index,
        embedding: new Array(DIMS).fill(Number(text.slice(1))),
      }))
      .reverse(),
    usage: { prompt_tokens: 1, total_tokens: 1 },
  });

function setup(responders: Responder[], options: { batchSize?: number; sendDimensions?: boolean } = {}) {
  const requests: EmbeddingsRequest[] = [];
  const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as EmbeddingsRequest;
    requests.push(body);
    const respond = responders.length > 1 ? responders.shift()! : responders[0]!;
    return respond(body);
  });
  const client = new OpenAI({
    apiKey: 'test-key',
    baseURL: 'http://embeddings.test/v1',
    maxRetries: 0,
    fetch: fetchMock as unknown as typeof fetch,
  });
  const provider = new OpenAICompatibleEmbeddingProvider({
    client,
    model: 'test-embedding-model',
    dimensions: DIMS,
    batchSize: options.batchSize ?? 2,
    sendDimensions: options.sendDimensions ?? true,
  });
  return { provider, requests };
}

const texts = ['t1', 't2', 't3', 't4', 't5'];

describe('OpenAICompatibleEmbeddingProvider', () => {
  it('embeds in batches and returns vectors in input order', async () => {
    const { provider, requests } = setup([okResponder]);
    const vectors = await provider.embed(texts);

    expect(requests.map((r) => r.input)).toEqual([['t1', 't2'], ['t3', 't4'], ['t5']]);
    expect(vectors.map((v) => v[0])).toEqual([1, 2, 3, 4, 5]);
  });

  it('sends the dimensions parameter only when configured to', async () => {
    const withDims = setup([okResponder], { sendDimensions: true });
    await withDims.provider.embed(['t1']);
    expect(withDims.requests[0]!.dimensions).toBe(DIMS);

    const withoutDims = setup([okResponder], { sendDimensions: false });
    await withoutDims.provider.embed(['t1']);
    expect(withoutDims.requests[0]).not.toHaveProperty('dimensions');
  });

  it('retries a 429 rate limit and then succeeds', async () => {
    const rateLimited: Responder = () =>
      Response.json({ error: { message: 'quota' } }, { status: 429, headers: { 'retry-after': '0' } });
    const { provider, requests } = setup([rateLimited, okResponder]);

    const vectors = await provider.embed(['t7']);
    expect(vectors).toEqual([[7, 7, 7, 7]]);
    expect(requests).toHaveLength(2);
  });

  it('does not retry an authentication error', async () => {
    const unauthorized: Responder = () =>
      Response.json({ error: { message: 'bad key' } }, { status: 401 });
    const { provider, requests } = setup([unauthorized]);

    await expect(provider.embed(['t1'])).rejects.toBeInstanceOf(OpenAI.AuthenticationError);
    expect(requests).toHaveLength(1);
  });

  it('fails clearly when the model returns the wrong vector size', async () => {
    const wrongSize: Responder = () =>
      Response.json({
        object: 'list',
        model: 'm',
        data: [{ object: 'embedding', index: 0, embedding: [1, 2, 3] }],
        usage: { prompt_tokens: 1, total_tokens: 1 },
      });
    const { provider } = setup([wrongSize]);
    await expect(provider.embed(['t1'])).rejects.toThrow(/returned 3 dimensions, expected 4/);
  });
});
