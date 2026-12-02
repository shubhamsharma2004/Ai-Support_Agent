// @vitest-environment happy-dom
/// <reference lib="dom" />
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it, vi } from 'vitest';

// In the happy-dom environment import.meta.url is not a file URL, so paths are resolved
// from the project root (vitest's working directory).
const WEB_DIR = path.resolve('web');

// Loads the real web/index.html and web/app.js into a simulated browser (happy-dom) with a
// fake API, and checks what the user sees.

const ALEX = { id: 'cust-1', name: 'Alex Morgan', email: 'alex.morgan@example.com' };
const conversation = {
  id: 'conv-1',
  customerId: ALEX.id,
  title: 'Refund question',
  status: 'open',
  summary: null,
  createdAt: '2026-12-02T10:00:00Z',
  updatedAt: '2026-12-02T10:00:00Z',
  messages: [
    { id: 'm1', role: 'user', content: 'Can I return opened earbuds?' },
    {
      id: 'm2',
      role: 'assistant',
      content: null,
      toolCalls: [{ id: 'call_1', name: 'search_knowledge_base', arguments: '{"query":"opened earbuds return"}' }],
    },
    { id: 'm3', role: 'tool', toolCallId: 'call_1', toolName: 'search_knowledge_base', content: '{"ok":true,"data":{}}' },
    {
      id: 'm4',
      role: 'assistant',
      content: 'Only if they are **defective** (source: refund-policy.txt). <img src=x onerror="window.hacked=true">',
      citations: [{ documentId: 'd1', documentName: 'refund-policy.txt', chunkId: 'c1', score: 0.6 }],
      usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120 },
    },
  ],
};

const sse = (events: [string, object][]) =>
  events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join('');

function fakeResponse(data: unknown, status = 200) {
  return { ok: status < 400, status, json: async () => data, body: null };
}

function streamResponse(text: string) {
  const bytes = new TextEncoder().encode(text);
  return {
    ok: true,
    status: 200,
    json: async () => null,
    body: new ReadableStream({
      start(controller) {
        // Split in two to prove events spanning network chunks are reassembled.
        controller.enqueue(bytes.slice(0, 40));
        controller.enqueue(bytes.slice(40));
        controller.close();
      },
    }),
  };
}

const requests: { method: string; url: string; headers: Record<string, string>; body?: unknown }[] = [];

const fetchMock = vi.fn(async (url: string, init: RequestInit = {}) => {
  const method = init.method ?? 'GET';
  requests.push({
    method,
    url,
    headers: (init.headers ?? {}) as Record<string, string>,
    body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
  });
  const route = `${method} ${url}`;
  const apiKey = (init.headers as Record<string, string> | undefined)?.['x-api-key'];
  // Settings data is deliberately slow, to reproduce navigating away mid-load.
  const slow = ['/api/v1/organization/system-prompt', '/api/v1/usage', '/api/v1/agent/system-prompt'];
  if (method === 'GET' && slow.some((path) => url.startsWith(path))) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    if (url === '/api/v1/organization/system-prompt') return fakeResponse({ version: 1, content: 'Persona', isActive: true });
    if (url === '/api/v1/organization/system-prompt/versions') return fakeResponse({ items: [] });
    if (url === '/api/v1/agent/system-prompt') {
      return fakeResponse({ rulesVersion: 'rules-v4', platformPersona: 'P', systemPrompt: 'S', organizationPromptVersion: 1 });
    }
    return fakeResponse({ totals: { llmCalls: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0 }, byModel: [], byDay: [] });
  }
  if (method === 'GET' && url.startsWith('/api/v1/tickets')) return fakeResponse({ items: [] });
  if (route === 'GET /api/v1/organization' && apiKey === 'sa_gada_test_key') {
    return fakeResponse({ id: 'org-2', name: 'Gada Electronics' });
  }
  if (route === 'GET /api/v1/organization') return fakeResponse({ id: 'org-1', name: 'Acme Gadgets' });
  if (route === 'GET /api/v1/customers') return fakeResponse({ items: [ALEX] });
  if (route === 'GET /api/v1/customers/cust-1') return fakeResponse({ ...ALEX, orders: [] });
  if (route === 'POST /api/v1/customers') {
    return fakeResponse({ id: 'cust-2', name: 'Rohan Mehta', email: 'rohan@example.com', phone: null }, 201);
  }
  if (route === 'POST /api/v1/customers/cust-1/orders') {
    return fakeResponse({ id: 'o1', orderNumber: 'GE-5001', totalCents: 4_299_900, currency: 'INR', items: [] }, 201);
  }
  if (route.startsWith('GET /api/v1/conversations?')) return fakeResponse({ items: [conversation] });
  if (route === 'GET /api/v1/conversations/conv-1') return fakeResponse(conversation);
  if (route === 'DELETE /api/v1/conversations/conv-1') return { ok: true, status: 204, json: async () => null, body: null };
  if (route === 'POST /api/v1/conversations/conv-1/messages/stream' && (init.body as string).includes('slow reply')) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    return streamResponse(sse([['delta', { text: 'Done.' }], ['done', { conversationId: 'conv-1', reply: 'Done.', citations: [], toolsUsed: [], usage: { totalTokens: 1 }, escalated: false, conversationStatus: 'open' }]]));
  }
  if (route === 'POST /api/v1/conversations/conv-1/messages/stream') {
    return streamResponse(
      sse([
        ['tool_call', { name: 'escalate_to_human' }],
        ['tool_result', { name: 'escalate_to_human', ok: true }],
        ['delta', { text: 'A human agent ' }],
        ['delta', { text: 'will follow up.' }],
        [
          'done',
          {
            conversationId: 'conv-1',
            reply: 'A human agent will follow up.',
            citations: [],
            toolsUsed: [{ name: 'escalate_to_human', ok: true }],
            usage: { totalTokens: 300 },
            escalated: true,
            conversationStatus: 'escalated',
          },
        ],
      ]),
    );
  }
  if (route === 'GET /api/v1/knowledge-bases') return fakeResponse({ items: [{ id: 'kb-1', name: 'Help Center' }] });
  if (route === 'GET /api/v1/knowledge-bases/kb-1/documents') {
    return fakeResponse({
      items: [
        { id: 'd1', knowledgeBaseId: 'kb-1', filename: 'refund-policy.txt', mimeType: 'text/plain', status: 'ready', chunkCount: 2, sizeBytes: 1800, createdAt: '2026-12-02T10:00:00Z', errorMessage: null },
        { id: 'd2', knowledgeBaseId: 'kb-1', filename: 'scan.pdf', mimeType: 'application/pdf', status: 'failed', chunkCount: 0, sizeBytes: 90_000, createdAt: '2026-12-02T10:00:00Z', errorMessage: 'No text could be extracted' },
      ],
    });
  }
  if (route === 'GET /api/v1/knowledge-bases/kb-1/documents/d1/chunks') {
    return fakeResponse({
      items: [
        { id: 'c1', chunkIndex: 0, content: 'Refund window: 30 days.', tokenCount: 6 },
        { id: 'c2', chunkIndex: 1, content: 'Opened earbuds only if defective.', tokenCount: 9 },
      ],
    });
  }
  return fakeResponse({ error: { code: 'NOT_FOUND', message: `Unexpected ${route}` } }, 404);
});

async function waitFor<T>(check: () => T | null | undefined | false, timeoutMs = 2_000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const text = (selector: string) => document.querySelector(selector)?.textContent ?? '';

describe('web console', () => {
  beforeAll(async () => {
    const html = await readFile(path.join(WEB_DIR, 'index.html'), 'utf8');
    const body = html.slice(html.indexOf('<body>') + 6, html.indexOf('</body>')).replace(/<script[\s\S]*?<\/script>/g, '');
    document.body.innerHTML = body;
    vi.stubGlobal('fetch', fetchMock);
    // Imported by URL so TypeScript doesn't try to type-check the plain JavaScript file.
    const appUrl = pathToFileURL(path.join(WEB_DIR, 'app.js')).href;
    await (await import(/* @vite-ignore */ appUrl)).ready;
  });

  it('signs in with the demo API key and shows the organization', async () => {
    await waitFor(() => text('#tenant-status').includes('Acme Gadgets'));
    expect(requests[0]).toMatchObject({
      url: '/api/v1/organization',
      headers: { 'x-api-key': 'sa_demo_acme_gadgets_local_dev_key' },
    });
  });

  it('renders the stored conversation: tool steps, the answer and its sources', async () => {
    await waitFor(() => document.querySelector('.message.assistant'));
    expect(text('.message.user')).toBe('Can I return opened earbuds?');
    expect(text('.activity')).toContain('Searched the knowledge base');
    expect(text('.activity .badge')).toBe('ok');
    expect(text('.message.assistant strong')).toBe('defective');
    expect(text('.message.assistant .sources')).toBe('Sources: refund-policy.txt (0.60)');
  });

  it('shows HTML from the LLM as plain text instead of running it', () => {
    expect(document.querySelector('.thread img')).toBeNull();
    expect(text('.message.assistant')).toContain('<img src=x onerror="window.hacked=true">');
    expect((window as unknown as { hacked?: boolean }).hacked).toBeUndefined();
  });

  it('streams a reply: tool activity, text pieces, then the escalated status', async () => {
    const input = document.querySelector<HTMLTextAreaElement>('#message-input')!;
    input.value = 'I want to talk to a real person';
    document.querySelector('#composer')!.dispatchEvent(new Event('submit', { cancelable: true }));

    await waitFor(() => text('.thread').includes('A human agent will follow up.'));
    const stream = requests.find((r) => r.url.endsWith('/messages/stream'));
    expect(stream?.headers['x-api-key']).toBe('sa_demo_acme_gadgets_local_dev_key');
    expect([...document.querySelectorAll('.activity')].at(-1)?.textContent).toContain('Escalated to a human agent');
    expect(text('#chat-header')).toContain('escalated');
    expect(input.value).toBe('');
  });

  it('shows documents with their processing status and errors', async () => {
    location.hash = '#knowledge';
    await waitFor(() => document.querySelector('#documents table'));
    const rows = [...document.querySelectorAll('#documents tbody tr')].map((row) => row.textContent);
    expect(rows[0]).toContain('refund-policy.txt');
    expect(rows[0]).toContain('ready');
    expect(rows[1]).toContain('failed');
    expect(rows[1]).toContain('No text could be extracted');
    expect(document.querySelector('.sidebar a.active')?.textContent).toBe('Knowledge base');
  });

  it('views a document: its chunks as the agent sees them, closed with Escape', async () => {
    const viewButton = [...document.querySelectorAll<HTMLButtonElement>('#documents tbody tr:first-child button')].find(
      (b) => b.textContent === 'View',
    )!;
    viewButton.click();

    await waitFor(() => document.querySelectorAll('.modal .chunk').length === 2);
    expect(text('.modal-header strong')).toBe('refund-policy.txt');
    const chunks = [...document.querySelectorAll('.modal .chunk')].map((c) => c.textContent);
    expect(chunks[0]).toContain('Chunk 1 of 2');
    expect(chunks[1]).toContain('Opened earbuds only if defective.');
    expect([...document.querySelectorAll('.modal button')].map((b) => b.textContent)).toEqual(
      expect.arrayContaining(['Open original', 'Download']),
    );

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(document.querySelector('.modal')).toBeNull();
  });

  it('reuses cached read-mostly data when switching pages', async () => {
    const kbListRequests = () => requests.filter((r) => r.url === '/api/v1/knowledge-bases').length;
    const before = kbListRequests();

    location.hash = '#chat';
    await waitFor(() => document.querySelector('#thread .message'));
    location.hash = '#knowledge';
    await waitFor(() => document.querySelector('#documents table'));

    // The knowledge base list came from sessionStorage; document statuses were fetched again.
    expect(kbListRequests()).toBe(before);
    expect(requests.filter((r) => r.url.endsWith('/documents')).length).toBeGreaterThan(1);
  });

  it('adds a customer and an order (prices typed in rupees are sent as paise)', async () => {
    location.hash = '#customers';
    const customerForm = await waitFor(
      () => document.querySelector<HTMLInputElement>('input[name="customerName"]')?.form,
    );
    (customerForm.elements.namedItem('customerName') as HTMLInputElement).value = 'Rohan Mehta';
    (customerForm.elements.namedItem('email') as HTMLInputElement).value = 'rohan@example.com';
    customerForm.dispatchEvent(new Event('submit', { cancelable: true }));
    await waitFor(() => requests.some((r) => r.method === 'POST' && r.url === '/api/v1/customers'));
    expect(requests.find((r) => r.method === 'POST' && r.url === '/api/v1/customers')?.body).toEqual({
      name: 'Rohan Mehta',
      email: 'rohan@example.com',
    });

    const orderForm = await waitFor(() => document.querySelector<HTMLFormElement>('.order-form'));
    const field = (name: string) => orderForm.elements.namedItem(name) as HTMLInputElement;
    field('orderNumber').value = 'GE-5001';
    field('itemName').value = 'Smart TV 55 inch';
    field('unitPrice').value = '42999';
    field('currency').value = 'INR';
    orderForm.dispatchEvent(new Event('submit', { cancelable: true }));

    const post = await waitFor(() => requests.find((r) => r.url === '/api/v1/customers/cust-1/orders'));
    expect(post.body).toMatchObject({
      orderNumber: 'GE-5001',
      status: 'processing',
      currency: 'INR',
      items: [{ name: 'Smart TV 55 inch', quantity: 1, unitPriceCents: 4_299_900 }],
    });
  });

  it('deletes a conversation after confirmation', async () => {
    location.hash = '#chat';
    const deleteButton = await waitFor(() =>
      [...document.querySelectorAll<HTMLButtonElement>('#chat-header button')].find((b) => b.textContent === 'Delete'),
    );
    vi.stubGlobal('confirm', () => true);
    deleteButton.click();

    await waitFor(() => requests.some((r) => r.method === 'DELETE' && r.url === '/api/v1/conversations/conv-1'));
    vi.unstubAllGlobals();
    vi.stubGlobal('fetch', fetchMock);
  });

  it('switching pages while a reply is still streaming causes no error', async () => {
    location.hash = '#chat';
    const input = await waitFor(() => document.querySelector<HTMLTextAreaElement>('#message-input'));
    await waitFor(() => document.querySelector('#thread .message'));
    input.value = 'slow reply please';
    document.querySelector('#composer')!.dispatchEvent(new Event('submit', { cancelable: true }));
    location.hash = '#customers'; // leave before the reply arrives

    await new Promise((resolve) => setTimeout(resolve, 500));
    const toastNode = document.querySelector<HTMLElement>('#toast')!;
    expect(toastNode.hidden || !toastNode.textContent?.includes('Cannot')).toBe(true);
  });

  it('a slow page finishing late never overwrites the page the user moved on to', async () => {
    location.hash = '#settings'; // its data takes 300 ms
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(document.querySelector('#view .loader')).not.toBeNull(); // a loader is shown meanwhile
    location.hash = '#tickets'; // the user moves on before Settings has loaded

    await waitFor(() => text('#view').includes('Tickets and escalations'));
    await new Promise((resolve) => setTimeout(resolve, 450)); // Settings' data arrives now
    expect(text('#view')).toContain('Tickets and escalations');
    expect(text('#view')).not.toContain('Could not load');
    expect(text('#view')).not.toContain('Platform persona');
  });

  it('remembers a pasted organization key by name in the picker', async () => {
    const select = document.querySelector<HTMLSelectElement>('#tenant-select')!;
    const customInput = document.querySelector<HTMLInputElement>('#custom-key')!;
    select.value = 'custom';
    select.dispatchEvent(new Event('change'));
    customInput.value = 'sa_gada_test_key';
    customInput.dispatchEvent(new Event('change'));

    await waitFor(() => text('#tenant-status').includes('Gada Electronics'));
    const selected = select.options[select.selectedIndex];
    expect(selected?.textContent).toBe('Gada Electronics');
    expect(customInput.hidden).toBe(true);
    expect(JSON.parse(localStorage.getItem('support-console.organizations') ?? '[]')).toEqual([
      { name: 'Gada Electronics', key: 'sa_gada_test_key' },
    ]);
  });
});
