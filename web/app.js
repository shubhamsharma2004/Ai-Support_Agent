// Support Console: a small no-build web app for the support agent API.
// It uses exactly the same REST endpoints as any other client, authenticated with an
// organization API key. All text from users and the LLM is inserted with textContent
// (never as HTML), so a message containing markup can't inject anything into the page.

const DEMO_TENANTS = [
  { label: 'Acme Gadgets (demo)', key: 'sa_demo_acme_gadgets_local_dev_key' },
  { label: 'Evergreen Outfitters (demo)', key: 'sa_demo_evergreen_outfitters_local_dev_key' },
];
const CUSTOM = 'custom';
const STORAGE_KEY = 'support-console.api-key';
const ORGS_KEY = 'support-console.organizations';
const POLL_MS = 2_000;
// Read-mostly data (organization, customers, knowledge base list, prompts) is cached per tab
// for this long, so switching pages doesn't repeat slow requests.
const CACHE_TTL_MS = 2 * 60_000;

const TOOL_LABELS = {
  search_knowledge_base: 'Searched the knowledge base',
  get_customer_details: 'Looked up customer details',
  get_order_status: 'Checked order status',
  create_support_ticket: 'Created a support ticket',
  escalate_to_human: 'Escalated to a human agent',
};

const SUGGESTIONS = [
  'Can I return opened earbuds?',
  'Where is my order ORD-1002?',
  'When will my order arrive?',
  'My smart watch arrived with a cracked screen.',
  'I want to talk to a real person.',
];

const state = {
  apiKey: '',
  org: null,
  view: 'chat',
  customers: [],
  customerId: null,
  conversations: [],
  conversationId: null,
  sending: false,
  knowledgeBases: [],
  knowledgeBaseId: null,
  pollTimer: null,
  // Incremented on every navigation; see render().
  renderSeq: 0,
};

// ---------------------------------------------------------------- helpers

const $ = (selector, root = document) => root.querySelector(selector);

/** Creates an element. Children are appended as nodes or as plain text, never parsed as HTML. */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), safe(value));
    } else if (key === 'value') node.value = value; // a <textarea> ignores the value attribute
    else if (typeof value !== 'string' && key in node) node[key] = value;
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : String(child));
  }
  return node;
}

/** Wraps an event handler so a failed request shows a message instead of failing silently. */
function safe(handler) {
  return (...args) => {
    try {
      const result = handler(...args);
      if (result instanceof Promise) result.catch((err) => toast(err.message, true));
    } catch (err) {
      toast(err.message, true);
    }
  };
}

function badge(text, kind = text) {
  return el('span', { class: `badge ${kind}` }, text.replace(/_/g, ' '));
}

/** Renders **bold** from LLM replies as <strong>, everything else as plain text. */
function richText(text) {
  const fragment = document.createDocumentFragment();
  text.split(/(\*\*[^*]+\*\*)/g).forEach((part) => {
    if (/^\*\*[^*]+\*\*$/.test(part)) fragment.append(el('strong', {}, part.slice(2, -2)));
    else if (part) fragment.append(part);
  });
  return fragment;
}

/** Tables scroll sideways inside this wrapper on narrow screens instead of breaking the layout. */
const tableWrap = (table) => el('div', { class: 'table-wrap' }, table);

/** On phones the conversation list is a panel toggled from the chat header. */
function conversationsToggle() {
  return el(
    'button',
    { class: 'mobile-only', type: 'button', onclick: () => $('.chat')?.classList.toggle('show-list') },
    'Conversations',
  );
}

/** Grows the message box with its content, up to the CSS max-height. */
function autosize(textarea) {
  textarea.style.height = 'auto';
  textarea.style.height = `${textarea.scrollHeight}px`;
}

const formatDate = (value) => (value ? new Date(value).toLocaleString() : '');
const formatBytes = (bytes) =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const ticketReference = (id) => `TCK-${id.replace(/-/g, '').slice(0, 8).toUpperCase()}`;

let toastTimer;
function toast(message, isError = false) {
  const node = $('#toast');
  node.textContent = message;
  node.className = `toast${isError ? ' error' : ''}`;
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (node.hidden = true), isError ? 6_000 : 3_000);
}

// ---------------------------------------------------------------- API client

class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function api(path, { method = 'GET', body, formData, headers = {} } = {}) {
  const requestHeaders = { 'x-api-key': state.apiKey, ...headers };
  let payload;
  if (formData) payload = formData;
  else if (body !== undefined) {
    requestHeaders['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const response = await fetch(path, { method, headers: requestHeaders, body: payload });
  if (response.status === 204) return null;
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiError(
      response.status,
      data?.error?.code ?? 'ERROR',
      data?.error?.message ?? `Request failed (${response.status})`,
    );
  }
  return data;
}

// ---------------------------------------------------------------- session cache

/** Short, non-reversible tag of the API key, so cached data of different organizations never mixes. */
function keyTag(apiKey) {
  let hash = 5381;
  for (const char of apiKey) hash = ((hash * 33) ^ char.charCodeAt(0)) >>> 0;
  return hash.toString(36);
}

const cacheKey = (path) => `support-console.cache:${keyTag(state.apiKey)}:${path}`;

/**
 * GET with a per-tab cache (sessionStorage): cleared when the tab closes, never shared with
 * other tabs. Only for data that rarely changes; anything live (document status,
 * conversations, tickets) always goes to the API.
 */
async function cachedApi(path) {
  try {
    const hit = JSON.parse(sessionStorage.getItem(cacheKey(path)) ?? 'null');
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.data;
  } catch {
    // storage unavailable or corrupt entry: fall through to the API
  }
  const data = await api(path);
  try {
    sessionStorage.setItem(cacheKey(path), JSON.stringify({ at: Date.now(), data }));
  } catch {
    // storage full or unavailable: the data still works, just uncached
  }
  return data;
}

/** Drops cached responses after a change, so the next read is fresh. */
function invalidateCache(...paths) {
  for (const path of paths) {
    try {
      sessionStorage.removeItem(cacheKey(path));
    } catch {
      // nothing to drop
    }
  }
}

/** Reads a Server-Sent Events response body and yields { event, data } objects. */
async function* readServerSentEvents(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let boundary;
    while ((boundary = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      let event = 'message';
      let data = '';
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data += line.slice(5).trim();
      }
      if (data) yield { event, data: JSON.parse(data) };
    }
  }
}

// ---------------------------------------------------------------- tenant selection

/**
 * Organizations added in this browser (created in Settings or pasted), remembered by name so
 * they appear in the picker. Stored in localStorage on this device only, like the selected key.
 */
function savedOrganizations() {
  try {
    const list = JSON.parse(localStorage.getItem(ORGS_KEY) ?? '[]');
    return Array.isArray(list) ? list.filter((o) => o && typeof o.key === 'string' && typeof o.name === 'string') : [];
  } catch {
    return [];
  }
}

function rememberOrganization(name, key) {
  if (DEMO_TENANTS.some((tenant) => tenant.key === key)) return;
  const list = savedOrganizations().filter((o) => o.key !== key);
  list.push({ name, key });
  try {
    localStorage.setItem(ORGS_KEY, JSON.stringify(list));
  } catch {
    // not critical: the organization just won't be listed next time
  }
}

/** Fills the organization picker: demo shops, remembered organizations, then "paste a key". */
function renderTenantOptions(selectedKey) {
  const select = $('#tenant-select');
  const known = [
    ...DEMO_TENANTS.map((tenant) => ({ label: tenant.label, key: tenant.key })),
    ...savedOrganizations().map((o) => ({ label: o.name, key: o.key })),
  ];
  select.replaceChildren(
    ...known.map((o) => el('option', { value: o.key }, o.label)),
    el('option', { value: CUSTOM }, 'Other organization (paste key)...'),
  );
  // Set after the options exist: "selected" on detached options isn't reliable in every browser.
  select.value = known.some((o) => o.key === selectedKey) ? selectedKey : CUSTOM;
}

function setupTenantPicker() {
  const select = $('#tenant-select');
  const customInput = $('#custom-key');

  let saved = '';
  try {
    saved = localStorage.getItem(STORAGE_KEY) ?? '';
  } catch {
    // storage unavailable (private mode): fall back to the first demo tenant
  }
  const initialKey = saved || DEMO_TENANTS[0].key;
  renderTenantOptions(initialKey);
  if (select.value === CUSTOM) {
    customInput.hidden = false;
    customInput.value = initialKey;
  }

  select.addEventListener('change', () => {
    customInput.hidden = select.value !== CUSTOM;
    if (select.value === CUSTOM) {
      customInput.value = '';
      customInput.focus();
    } else switchTenant(select.value);
  });
  customInput.addEventListener('change', () => switchTenant(customInput.value.trim()));

  return initialKey;
}

async function switchTenant(apiKey) {
  stopPolling();
  Object.assign(state, {
    apiKey,
    org: null,
    customers: [],
    customerId: null,
    conversations: [],
    conversationId: null,
    knowledgeBases: [],
    knowledgeBaseId: null,
  });
  try {
    localStorage.setItem(STORAGE_KEY, apiKey);
  } catch {
    // not critical
  }

  const status = $('#tenant-status');
  status.className = 'tenant-status';
  if (!apiKey) {
    status.textContent = 'Enter an API key';
    $('#view').replaceChildren(el('p', { class: 'empty' }, 'Choose an organization to start.'));
    return;
  }
  status.textContent = 'Signing in...';
  try {
    state.org = await cachedApi('/api/v1/organization');
    status.textContent = `Signed in as ${state.org.name}`;
    // A pasted key that works is remembered under the organization's name.
    rememberOrganization(state.org.name, apiKey);
    renderTenantOptions(apiKey);
    $('#custom-key').hidden = $('#tenant-select').value !== CUSTOM;
  } catch (err) {
    status.textContent = err.status === 401 ? 'Invalid API key' : err.message;
    status.className = 'tenant-status error';
    $('#view').replaceChildren(
      el('p', { class: 'empty' }, 'This API key was not accepted. Did you run npm run db:seed?'),
    );
    return;
  }
  await render();
}

// ---------------------------------------------------------------- routing

const VIEWS = {
  chat: renderChat,
  customers: renderCustomers,
  knowledge: renderKnowledge,
  tickets: renderTickets,
  settings: renderSettings,
};

/** Thrown inside a page that was left before its data arrived; it just stops quietly. */
class StaleRender extends Error {}

/**
 * Shows a page. Navigation can happen while the previous page is still loading (slow
 * requests), so every render gets a sequence number and only the newest one may draw:
 * an older render that finishes later is discarded instead of overwriting the current page.
 */
async function render() {
  stopPolling();
  const seq = ++state.renderSeq;
  const view = location.hash.slice(1);
  state.view = view in VIEWS ? view : 'chat';
  document.querySelectorAll('.sidebar a[data-view]').forEach((link) => {
    link.classList.toggle('active', link.dataset.view === state.view);
  });
  if (!state.org) return;

  // Immediate feedback instead of a frozen page while the data loads.
  $('#view').replaceChildren(loader());
  // Pages draw through this root; once a newer render has started, drawing stops the old one.
  const root = {
    replaceChildren: (...nodes) => {
      if (seq !== state.renderSeq) throw new StaleRender();
      $('#view').replaceChildren(...nodes);
    },
  };
  try {
    await VIEWS[state.view](root);
  } catch (err) {
    if (err instanceof StaleRender || seq !== state.renderSeq) return;
    $('#view').replaceChildren(
      el(
        'div',
        { class: 'empty' },
        el('p', {}, `Could not load this page: ${err.message}`),
        el('button', { onclick: () => render() }, 'Retry'),
      ),
    );
  }
}

/** Spinner for slow loads; after a while explains the most common reason. */
function loader(label = 'Loading...') {
  const node = el('div', { class: 'loader', role: 'status' }, el('span', { class: 'spinner', 'aria-hidden': 'true' }), el('span', {}, label));
  setTimeout(() => {
    if (node.isConnected) {
      node.append(el('span', { class: 'small' }, 'Still loading... the free database pauses when idle and can take a few seconds to wake up.'));
    }
  }, 8_000);
  return node;
}

function stopPolling() {
  clearTimeout(state.pollTimer);
  state.pollTimer = null;
}

// ---------------------------------------------------------------- chat view

async function renderChat(root) {
  state.customers = (await cachedApi('/api/v1/customers')).items;
  if (!state.customers.some((c) => c.id === state.customerId)) {
    state.customerId = state.customers[0]?.id ?? null;
    state.conversationId = null;
  }

  const customerSelect = el(
    'select',
    {
      'aria-label': 'Customer',
      onchange: async (event) => {
        state.customerId = event.target.value;
        state.conversationId = null;
        await loadConversations();
        await openConversation(null);
      },
    },
    state.customers.map((c) =>
      el('option', { value: c.id, selected: c.id === state.customerId }, `${c.name} (${c.email})`),
    ),
  );

  root.replaceChildren(
    el(
      'div',
      { class: 'chat' },
      el(
        'section',
        { class: 'panel chat-side' },
        el('label', { class: 'muted small', for: 'customer-select' }, 'Chatting as customer'),
        Object.assign(customerSelect, { id: 'customer-select' }),
        el('div', { class: 'row' }, el('strong', {}, 'Conversations'), el('span', { class: 'spacer' }),
          el('button', { class: 'primary', onclick: newConversation }, 'New')),
        el('ul', { class: 'conversation-list', id: 'conversation-list' }),
      ),
      el(
        'section',
        { class: 'panel chat-main' },
        el('div', { class: 'chat-header', id: 'chat-header' }),
        el('div', { class: 'thread', id: 'thread' }),
        el('div', { class: 'suggestions', id: 'suggestions' }),
        el(
          'form',
          { class: 'composer', id: 'composer', onsubmit: sendMessage },
          el('textarea', {
            id: 'message-input',
            rows: 1,
            maxLength: 4000,
            placeholder: 'Write a message as the customer...',
            oninput: (event) => autosize(event.target),
            onkeydown: (event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                $('#composer').requestSubmit();
              }
            },
          }),
          el('button', { class: 'primary', type: 'submit', id: 'send-button' }, 'Send'),
        ),
      ),
    ),
  );

  if (!state.customerId) {
    $('#thread').replaceChildren(
      el(
        'div',
        { class: 'empty' },
        el('p', {}, 'This organization has no customers yet. Add one to chat as them (and give them orders the agent can look up).'),
        el('button', { class: 'primary', onclick: () => (location.hash = '#customers') }, 'Add a customer'),
      ),
    );
    $('.chat-side').hidden = true;
    $('#composer').hidden = true;
    return;
  }
  await loadConversations();
  await openConversation(state.conversationId ?? state.conversations[0]?.id ?? null);
}

async function loadConversations() {
  state.conversations = (await api(`/api/v1/conversations?customerId=${state.customerId}`)).items;
  renderConversationList();
}

function renderConversationList() {
  const list = $('#conversation-list');
  if (!list) return;
  list.replaceChildren(
    ...(state.conversations.length
      ? state.conversations.map((c) =>
          el(
            'li',
            {},
            el(
              'button',
              { class: c.id === state.conversationId ? 'active' : '', onclick: () => openConversation(c.id) },
              el('span', { class: 'conversation-title' }, c.title ?? 'New conversation'),
              el('span', { class: 'row small muted' }, badge(c.status), formatDate(c.updatedAt)),
            ),
          ),
        )
      : [el('li', { class: 'muted small' }, 'No conversations yet. Send a message to start one.')]),
  );
}

async function newConversation() {
  state.conversationId = null;
  renderConversationList();
  await openConversation(null);
  $('#message-input')?.focus();
}

async function openConversation(conversationId) {
  state.conversationId = conversationId;
  renderConversationList();
  $('.chat')?.classList.remove('show-list');
  const thread = $('#thread');
  const header = $('#chat-header');
  const suggestions = $('#suggestions');
  if (!thread || !header || !suggestions) return; // the chat page is no longer shown

  if (!conversationId) {
    header.replaceChildren(conversationsToggle(), el('strong', {}, 'New conversation'));
    thread.replaceChildren(
      el('p', { class: 'empty' }, 'Ask a question as this customer. The agent decides whether to search documents, call tools, ask for details or escalate.'),
    );
    suggestions.replaceChildren(
      ...SUGGESTIONS.map((text) => el('button', { type: 'button', onclick: () => fillMessage(text) }, text)),
    );
    return;
  }

  thread.replaceChildren(loader('Loading conversation...'));
  suggestions.replaceChildren();
  const conversation = await api(`/api/v1/conversations/${conversationId}`);
  // The user may have opened another conversation (or page) while this one was loading.
  if (!thread.isConnected || state.conversationId !== conversationId) return;
  renderChatHeader(conversation);
  thread.replaceChildren();

  // Rebuild the thread from stored messages: tool calls become activity lines, and each
  // tool result marks its call as ok / failed.
  const activities = new Map();
  for (const message of conversation.messages) {
    if (message.role === 'user') thread.append(userBubble(message.content));
    else if (message.role === 'assistant' && message.toolCalls?.length) {
      for (const call of message.toolCalls) {
        const line = activityLine(call.name, call.arguments);
        activities.set(call.id, line);
        thread.append(line);
      }
    } else if (message.role === 'tool') {
      let ok = false;
      try {
        ok = JSON.parse(message.content).ok === true;
      } catch {
        // unparsable result: shown as failed
      }
      setActivityResult(activities.get(message.toolCallId), ok);
    } else if (message.role === 'assistant') {
      thread.append(assistantBubble(message.content ?? '', message.citations ?? [], message.usage));
    }
  }
  if (conversation.summary) {
    thread.prepend(el('p', { class: 'muted small' }, `Earlier messages are summarized for the model: ${conversation.summary}`));
  }
  thread.scrollTop = thread.scrollHeight;
}

function renderChatHeader(conversation) {
  $('#chat-header')?.replaceChildren(
    conversationsToggle(),
    el('strong', { class: 'conversation-title' }, conversation.title ?? 'Conversation'),
    badge(conversation.status),
    el('span', { class: 'spacer' }),
    conversation.status === 'closed'
      ? el('button', { onclick: () => setConversationStatus(conversation.id, 'open') }, 'Reopen')
      : el('button', { onclick: () => setConversationStatus(conversation.id, 'closed') }, 'Close'),
    el('button', { class: 'danger', onclick: () => deleteConversation(conversation.id) }, 'Delete'),
  );
}

async function deleteConversation(conversationId) {
  if (!confirm('Delete this conversation and all its messages? Tickets created from it are kept.')) return;
  await api(`/api/v1/conversations/${conversationId}`, { method: 'DELETE' });
  toast('Conversation deleted');
  state.conversationId = null;
  await loadConversations();
  await openConversation(state.conversations[0]?.id ?? null);
}

async function setConversationStatus(conversationId, status) {
  try {
    await api(`/api/v1/conversations/${conversationId}`, { method: 'PATCH', body: { status } });
    await loadConversations();
    await openConversation(conversationId);
  } catch (err) {
    toast(err.message, true);
  }
}

function fillMessage(text) {
  const input = $('#message-input');
  input.value = text;
  autosize(input);
  input.focus();
}

function userBubble(text) {
  return el('div', { class: 'message user' }, text);
}

function assistantBubble(text, citations = [], usage = null) {
  const bubble = el('div', { class: 'message assistant' }, richText(text));
  decorateAssistant(bubble, citations, usage);
  return bubble;
}

function decorateAssistant(bubble, citations, usage) {
  if (citations.length) {
    bubble.append(
      el('div', { class: 'sources' }, 'Sources: ', citations.map((c) => `${c.documentName} (${c.score.toFixed(2)})`).join(', ')),
    );
  }
  if (usage) bubble.append(el('div', { class: 'meta' }, `${usage.totalTokens} tokens`));
}

function activityLine(name, args) {
  let shownArgs = '';
  try {
    const parsed = JSON.parse(args || '{}');
    shownArgs = Object.values(parsed).join(', ');
  } catch {
    shownArgs = args;
  }
  return el(
    'div',
    { class: 'activity' },
    el('span', { class: 'activity-state' }, '...'),
    TOOL_LABELS[name] ?? name,
    el('code', {}, name),
    shownArgs ? el('span', { class: 'muted' }, shownArgs) : null,
  );
}

function setActivityResult(line, ok) {
  if (!line) return;
  line.querySelector('.activity-state').replaceWith(badge(ok ? 'ok' : 'failed'));
}

async function sendMessage(event) {
  event.preventDefault();
  const input = $('#message-input');
  const message = input.value.trim();
  if (!message || state.sending) return;

  // Elements are kept as references, not looked up again later: the user may switch pages
  // while the reply streams, and then the lookup would find nothing. Updating a detached
  // element is harmless; the server still stores the whole turn.
  const sendButton = $('#send-button');
  const thread = $('#thread');
  state.sending = true;
  sendButton.disabled = true;
  input.value = '';
  autosize(input);
  $('#suggestions').replaceChildren();
  thread.querySelector('.empty')?.remove();

  try {
    if (!state.conversationId) {
      const created = await api('/api/v1/conversations', { method: 'POST', body: { customerId: state.customerId } });
      state.conversationId = created.id;
    }
    thread.append(userBubble(message));
    await streamReply(state.conversationId, message, thread);
    await loadConversations();
  } catch (err) {
    thread.append(el('div', { class: 'message error' }, err.message));
  } finally {
    state.sending = false;
    sendButton.disabled = false;
    if (thread.isConnected) {
      thread.scrollTop = thread.scrollHeight;
      input.focus();
    }
  }
}

/** Sends one message through the streaming endpoint and renders events as they arrive. */
async function streamReply(conversationId, message, thread) {
  const response = await fetch(`/api/v1/conversations/${conversationId}/messages/stream`, {
    method: 'POST',
    headers: { 'x-api-key': state.apiKey, 'content-type': 'application/json' },
    body: JSON.stringify({ message }),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new ApiError(response.status, data?.error?.code, data?.error?.message ?? `Request failed (${response.status})`);
  }

  const bubble = el('div', { class: 'message assistant' }, el('span', { class: 'typing' }, 'Thinking...'));
  thread.append(bubble);
  let text = '';
  let pendingActivity = null;
  let finished = false;

  for await (const { event, data } of readServerSentEvents(response)) {
    if (event === 'done' || event === 'error') finished = true;
    if (event === 'tool_call') {
      pendingActivity = activityLine(data.name, '');
      bubble.before(pendingActivity);
    } else if (event === 'tool_result') {
      setActivityResult(pendingActivity, data.ok);
    } else if (event === 'delta') {
      text += data.text;
      bubble.replaceChildren(richText(text));
    } else if (event === 'done') {
      bubble.replaceChildren(richText(data.reply));
      decorateAssistant(bubble, data.citations, data.usage);
      renderChatHeader({ id: conversationId, title: null, status: data.conversationStatus, ...currentConversation() });
      if (data.escalated) toast('The conversation was escalated to a human agent.');
    } else if (event === 'error') {
      bubble.className = 'message error';
      bubble.replaceChildren(data.message);
    }
    thread.scrollTop = thread.scrollHeight;
  }

  if (!finished) {
    bubble.className = 'message error';
    bubble.replaceChildren('The connection was interrupted before the reply finished. Please try again.');
  }
}

function currentConversation() {
  const conversation = state.conversations.find((c) => c.id === state.conversationId);
  return conversation ? { title: conversation.title } : {};
}

// ---------------------------------------------------------------- customers view

const ORDER_STATUSES = ['pending', 'processing', 'shipped', 'delivered', 'cancelled', 'refunded'];

function formatMoney(cents, currency) {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency}`;
  }
}

async function renderCustomers(root) {
  state.customers = (await cachedApi('/api/v1/customers')).items;
  if (!state.customers.some((c) => c.id === state.customerId)) {
    state.customerId = state.customers[0]?.id ?? null;
  }

  root.replaceChildren(
    el(
      'section',
      { class: 'panel' },
      el('h2', {}, 'Customers'),
      el('p', { class: 'muted small' }, 'Mock shop data for the demo: the agent\'s get_customer_details and get_order_status tools read these customers and their orders.'),
      el(
        'form',
        { class: 'row', onsubmit: addCustomer },
        el('input', { name: 'customerName', placeholder: 'Name', required: true, maxLength: 100 }),
        el('input', { name: 'email', type: 'email', placeholder: 'Email', required: true, maxLength: 254 }),
        el('input', { name: 'phone', placeholder: 'Phone (optional)', maxLength: 30 }),
        el('button', { class: 'primary', type: 'submit' }, 'Add customer'),
      ),
      state.customers.length
        ? tableWrap(
            el(
              'table',
              {},
              el('thead', {}, el('tr', {}, ['Name', 'Email', 'Phone', ''].map((h) => el('th', {}, h)))),
              el(
                'tbody',
                {},
                state.customers.map((customer) =>
                  el(
                    'tr',
                    {},
                    el('td', {}, customer.id === state.customerId ? el('strong', {}, customer.name) : customer.name),
                    el('td', {}, customer.email),
                    el('td', {}, customer.phone ?? ''),
                    el(
                      'td',
                      { class: 'row' },
                      el('button', { onclick: () => selectCustomer(customer.id) }, 'Orders'),
                      el('button', { onclick: () => chatAs(customer.id) }, 'Chat as'),
                    ),
                  ),
                ),
              ),
            ),
          )
        : el('p', { class: 'empty' }, 'No customers yet. Add the first one above.'),
    ),
    el('section', { class: 'panel', id: 'orders-panel' }),
  );
  await loadOrders();
}

function selectCustomer(customerId) {
  state.customerId = customerId;
  return render();
}

function chatAs(customerId) {
  state.customerId = customerId;
  state.conversationId = null;
  location.hash = '#chat';
}

async function addCustomer(event) {
  event.preventDefault();
  const form = event.target;
  try {
    const customer = await api('/api/v1/customers', {
      method: 'POST',
      body: {
        name: form.customerName.value.trim(),
        email: form.email.value.trim(),
        ...(form.phone.value.trim() ? { phone: form.phone.value.trim() } : {}),
      },
    });
    invalidateCache('/api/v1/customers');
    state.customerId = customer.id;
    toast(`${customer.name} added`);
    await render();
  } catch (err) {
    toast(err.message, true);
  }
}

async function loadOrders() {
  const panel = $('#orders-panel');
  if (!panel) return;
  const customer = state.customers.find((c) => c.id === state.customerId);
  if (!customer) {
    panel.hidden = true;
    return;
  }
  panel.replaceChildren(loader('Loading orders...'));
  const details = await api(`/api/v1/customers/${customer.id}`);
  if (!panel.isConnected) return; // left the page while loading
  const defaultCurrency = details.orders[0]?.currency ?? 'USD';

  panel.replaceChildren(
    el('div', { class: 'row' }, el('h2', {}, `Orders of ${customer.name}`), el('span', { class: 'spacer' }), el('button', { onclick: () => chatAs(customer.id) }, `Chat as ${customer.name}`)),
    details.orders.length
      ? tableWrap(
          el(
            'table',
            {},
            el('thead', {}, el('tr', {}, ['Order', 'Status', 'Items', 'Total', 'Shipping', 'Estimated delivery'].map((h) => el('th', {}, h)))),
            el(
              'tbody',
              {},
              details.orders.map((order) =>
                el(
                  'tr',
                  {},
                  el('td', {}, el('strong', {}, order.orderNumber), el('div', { class: 'small muted' }, formatDate(order.placedAt))),
                  el('td', {}, badge(order.status, order.status === 'delivered' ? 'ok' : order.status)),
                  el('td', { class: 'small' }, order.items.map((item) => `${item.quantity} x ${item.name}`).join(', ')),
                  el('td', {}, formatMoney(order.totalCents, order.currency)),
                  el('td', { class: 'small' }, [order.carrier, order.trackingNumber].filter(Boolean).join(' · ')),
                  el('td', { class: 'small' }, order.estimatedDelivery ?? ''),
                ),
              ),
            ),
          ),
        )
      : el('p', { class: 'muted' }, 'No orders yet.'),
    el('h3', {}, 'Add an order'),
    el(
      'form',
      { class: 'order-form', onsubmit: (event) => addOrder(event, customer.id) },
      el('input', { name: 'orderNumber', placeholder: 'Order number, e.g. GE-5001', required: true, maxLength: 40 }),
      el('select', { name: 'status', 'aria-label': 'Status' }, ORDER_STATUSES.map((s) => el('option', { value: s, selected: s === 'processing' }, s))),
      el('input', { name: 'itemName', placeholder: 'Item, e.g. Smart TV 55 inch', required: true, maxLength: 200 }),
      el('input', { name: 'quantity', type: 'number', min: '1', value: '1', required: true, 'aria-label': 'Quantity' }),
      el('input', { name: 'unitPrice', type: 'number', min: '0', step: '0.01', placeholder: 'Unit price', required: true }),
      el('input', { name: 'currency', value: defaultCurrency, maxLength: 3, required: true, 'aria-label': 'Currency', title: '3-letter code, e.g. INR or USD' }),
      el('input', { name: 'carrier', placeholder: 'Carrier (optional)', maxLength: 50 }),
      el('input', { name: 'trackingNumber', placeholder: 'Tracking number (optional)', maxLength: 60 }),
      el('input', { name: 'estimatedDelivery', type: 'date', 'aria-label': 'Estimated delivery' }),
      el('button', { class: 'primary', type: 'submit' }, 'Add order'),
    ),
  );
}

async function addOrder(event, customerId) {
  event.preventDefault();
  const form = event.target;
  const optional = (value) => (value.trim() ? value.trim() : undefined);
  try {
    const order = await api(`/api/v1/customers/${customerId}/orders`, {
      method: 'POST',
      body: {
        orderNumber: form.orderNumber.value.trim(),
        status: form.status.value,
        currency: form.currency.value.trim(),
        items: [
          {
            name: form.itemName.value.trim(),
            quantity: Number(form.quantity.value),
            // Prices are typed in rupees/dollars; the API stores integer paise/cents.
            unitPriceCents: Math.round(Number(form.unitPrice.value) * 100),
          },
        ],
        carrier: optional(form.carrier.value),
        trackingNumber: optional(form.trackingNumber.value),
        estimatedDelivery: optional(form.estimatedDelivery.value),
      },
    });
    toast(`Order ${order.orderNumber} added (${formatMoney(order.totalCents, order.currency)})`);
    await loadOrders();
  } catch (err) {
    toast(err.message, true);
  }
}

// ---------------------------------------------------------------- knowledge base view

async function renderKnowledge(root) {
  state.knowledgeBases = (await cachedApi('/api/v1/knowledge-bases')).items;
  if (!state.knowledgeBases.some((kb) => kb.id === state.knowledgeBaseId)) {
    state.knowledgeBaseId = state.knowledgeBases[0]?.id ?? null;
  }

  const fileInput = el('input', { type: 'file', accept: '.pdf,.txt', multiple: true, hidden: true, onchange: (e) => uploadFiles(e.target.files) });
  const dropzone = el(
    'div',
    {
      class: `dropzone${state.knowledgeBaseId ? '' : ' disabled'}`,
      ondragover: (e) => {
        e.preventDefault();
        dropzone.classList.add('dragging');
      },
      ondragleave: () => dropzone.classList.remove('dragging'),
      ondrop: (e) => {
        e.preventDefault();
        dropzone.classList.remove('dragging');
        uploadFiles(e.dataTransfer.files);
      },
    },
    'Drop PDF or TXT files here, or ',
    el('button', { class: 'link', type: 'button', onclick: () => fileInput.click() }, 'choose files'),
    fileInput,
  );

  root.replaceChildren(
    el(
      'section',
      { class: 'panel' },
      el('h2', {}, 'Knowledge bases'),
      el(
        'div',
        { class: 'row' },
        state.knowledgeBases.length
          ? el(
              'select',
              {
                id: 'kb-select',
                'aria-label': 'Knowledge base',
                onchange: (e) => {
                  state.knowledgeBaseId = e.target.value;
                  loadDocuments();
                },
              },
              state.knowledgeBases.map((kb) => el('option', { value: kb.id, selected: kb.id === state.knowledgeBaseId }, kb.name)),
            )
          : el('span', { class: 'muted' }, 'No knowledge bases yet. Create one (e.g. "Help Center") to upload documents.'),
        el('span', { class: 'spacer' }),
        el(
          'form',
          { class: 'row', onsubmit: createKnowledgeBase },
          el('input', { name: 'kbName', placeholder: 'New knowledge base name', required: true, maxLength: 100 }),
          el('button', { type: 'submit' }, 'Create'),
        ),
      ),
    ),
    el(
      'section',
      { class: 'panel' },
      el('h2', {}, 'Documents'),
      dropzone,
      el('div', { id: 'documents' }),
    ),
    el(
      'section',
      { class: 'panel' },
      el('h2', {}, 'Test retrieval'),
      el('p', { class: 'muted small' }, 'Runs the same semantic search the agent uses, without the LLM. Scores below the threshold are hidden from the agent.'),
      el(
        'form',
        { class: 'row', onsubmit: runSearch },
        el('input', { name: 'query', placeholder: 'e.g. Can I return an opened item?', required: true, style: 'flex:1' }),
        el('label', { class: 'row small muted' }, el('input', { type: 'checkbox', name: 'all' }), 'show all scores'),
        el('button', { class: 'primary', type: 'submit' }, 'Search'),
      ),
      el('div', { id: 'search-results' }),
    ),
  );
  await loadDocuments();
}

async function createKnowledgeBase(event) {
  event.preventDefault();
  const form = event.target;
  try {
    // (form.name would be the form's own name property, hence "kbName")
    const kb = await api('/api/v1/knowledge-bases', { method: 'POST', body: { name: form.kbName.value.trim() } });
    invalidateCache('/api/v1/knowledge-bases');
    state.knowledgeBaseId = kb.id;
    toast(`Knowledge base "${kb.name}" created`);
    await render();
  } catch (err) {
    toast(err.message, true);
  }
}

async function loadDocuments() {
  stopPolling();
  const container = $('#documents');
  if (!container) return;
  if (!state.knowledgeBaseId) {
    container.replaceChildren(el('p', { class: 'empty' }, 'Create a knowledge base first.'));
    return;
  }
  // Spinner only on the first load; status refreshes update the table in place.
  if (!container.querySelector('table')) container.replaceChildren(loader('Loading documents...'));
  const documents = (await api(`/api/v1/knowledge-bases/${state.knowledgeBaseId}/documents`)).items;
  // Left the page meanwhile: don't draw, and don't schedule another status refresh.
  if (!container.isConnected) return;
  container.replaceChildren(
    documents.length
      ? tableWrap(el(
          'table',
          {},
          el('thead', {}, el('tr', {}, ['File', 'Status', 'Chunks', 'Size', 'Uploaded', ''].map((h) => el('th', {}, h)))),
          el(
            'tbody',
            {},
            documents.map((doc) =>
              el(
                'tr',
                {},
                el('td', {}, doc.filename),
                el('td', {}, badge(doc.status), doc.errorMessage ? el('div', { class: 'error-text' }, doc.errorMessage) : null),
                el('td', {}, String(doc.chunkCount)),
                el('td', {}, formatBytes(doc.sizeBytes)),
                el('td', { class: 'small muted' }, formatDate(doc.createdAt)),
                el(
                  'td',
                  { class: 'row' },
                  el('button', { onclick: () => viewDocument(doc) }, 'View'),
                  el('button', { onclick: () => documentAction(doc, 'reindex') }, 'Reindex'),
                  el('button', { class: 'danger', onclick: () => documentAction(doc, 'delete') }, 'Delete'),
                ),
              ),
            ),
          ),
        ))
      : el('p', { class: 'empty' }, 'No documents yet. Upload one above.'),
  );

  // Documents are processed by the background worker; refresh until all are finished.
  if (documents.some((doc) => doc.status === 'pending' || doc.status === 'processing')) {
    state.pollTimer = setTimeout(() => loadDocuments().catch((err) => toast(err.message, true)), POLL_MS);
  }
}

async function uploadFiles(files) {
  if (!state.knowledgeBaseId) {
    toast('Create a knowledge base first, then upload documents into it.', true);
    return;
  }
  for (const file of files) {
    const formData = new FormData();
    formData.append('file', file);
    try {
      await api(`/api/v1/knowledge-bases/${state.knowledgeBaseId}/documents`, { method: 'POST', formData });
      toast(`${file.name} uploaded, processing...`);
    } catch (err) {
      toast(`${file.name}: ${err.message}`, true);
    }
  }
  await loadDocuments();
}

async function documentAction(doc, action) {
  const base = `/api/v1/knowledge-bases/${state.knowledgeBaseId}/documents/${doc.id}`;
  try {
    if (action === 'delete') {
      if (!confirm(`Delete ${doc.filename} and its chunks?`)) return;
      await api(base, { method: 'DELETE' });
      toast(`${doc.filename} deleted`);
    } else {
      await api(`${base}/reindex`, { method: 'POST' });
      toast(`${doc.filename} queued for reindexing`);
    }
  } catch (err) {
    toast(err.message, true);
  }
  await loadDocuments();
}

// ---------------------------------------------------------------- document viewer

/** A dialog over the page. Closes with the X button, the Escape key or a click outside. */
function openModal(title, ...content) {
  const overlay = el('div', { class: 'modal-overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': title });
  const close = () => {
    overlay.remove();
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (event) => event.key === 'Escape' && close();
  overlay.addEventListener('click', (event) => event.target === overlay && close());
  document.addEventListener('keydown', onKey);
  overlay.append(
    el(
      'div',
      { class: 'modal' },
      el('div', { class: 'modal-header' }, el('strong', {}, title), el('span', { class: 'spacer' }), el('button', { 'aria-label': 'Close', onclick: close }, 'Close')),
      el('div', { class: 'modal-body' }, ...content),
    ),
  );
  document.body.append(overlay);
  return overlay;
}

function documentUrl(doc, suffix = '') {
  return `/api/v1/knowledge-bases/${doc.knowledgeBaseId}/documents/${doc.id}${suffix}`;
}

/** Fetches the original file with the API key in a header (never in the URL, where it would be logged). */
async function fetchDocumentFile(doc) {
  const response = await fetch(documentUrl(doc, '/file'), { headers: { 'x-api-key': state.apiKey } });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new ApiError(response.status, data?.error?.code, data?.error?.message ?? `Request failed (${response.status})`);
  }
  return response.blob();
}

async function openOriginal(doc) {
  // Opened right away, inside the click: tabs opened after an await are blocked as pop-ups.
  const tab = window.open('', '_blank');
  try {
    const url = URL.createObjectURL(await fetchDocumentFile(doc));
    if (tab) tab.location.href = url;
    else saveBlobUrl(url, doc.filename);
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (err) {
    tab?.close();
    toast(err.message, true);
  }
}

async function downloadOriginal(doc) {
  const url = URL.createObjectURL(await fetchDocumentFile(doc));
  saveBlobUrl(url, doc.filename);
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function saveBlobUrl(url, filename) {
  const link = el('a', { href: url, download: filename, hidden: true });
  document.body.append(link);
  link.click();
  link.remove();
}

async function viewDocument(doc) {
  const chunkList = el('div', { class: 'chunks' }, el('p', { class: 'muted' }, 'Loading...'));
  openModal(
    doc.filename,
    el(
      'div',
      { class: 'row' },
      badge(doc.status),
      el('span', { class: 'muted small' }, `${formatBytes(doc.sizeBytes)} · ${doc.mimeType} · uploaded ${formatDate(doc.createdAt)}`),
      el('span', { class: 'spacer' }),
      el('button', { onclick: () => openOriginal(doc) }, 'Open original'),
      el('button', { onclick: () => downloadOriginal(doc) }, 'Download'),
    ),
    doc.errorMessage ? el('p', { class: 'error-text' }, doc.errorMessage) : null,
    el('h3', {}, 'Extracted text, as the agent sees it'),
    el('p', { class: 'muted small' }, 'The worker extracts the text, cleans it up and splits it into chunks of about 800 tokens. Each chunk is embedded and searched on its own.'),
    chunkList,
  );

  const chunks = (await api(documentUrl(doc, '/chunks'))).items;
  chunkList.replaceChildren(
    ...(chunks.length
      ? chunks.map((chunk) =>
          el(
            'div',
            { class: 'chunk' },
            el('div', { class: 'muted small' }, `Chunk ${chunk.chunkIndex + 1} of ${chunks.length} · ~${chunk.tokenCount} tokens`),
            el('p', {}, chunk.content),
          ),
        )
      : [el('p', { class: 'empty' }, doc.status === 'ready' ? 'This document has no chunks.' : `No chunks yet: the document is ${doc.status}.`)]),
  );
}

async function runSearch(event) {
  event.preventDefault();
  const form = event.target;
  const results = $('#search-results');
  results.replaceChildren(el('p', { class: 'muted' }, 'Searching...'));
  try {
    const body = { query: form.query.value.trim(), ...(form.all.checked ? { minScore: 0 } : {}) };
    const response = await api('/api/v1/retrieval/search', { method: 'POST', body });
    results.replaceChildren(
      ...(response.found
        ? response.chunks.map((chunk) =>
            el(
              'div',
              { class: 'result' },
              el('div', { class: 'row' }, el('strong', {}, chunk.documentName), el('span', { class: 'spacer' }), el('span', { class: 'muted small' }, `score ${chunk.score.toFixed(3)}`)),
              el('div', { class: 'score-bar' }, el('span', { style: `width:${Math.max(0, Math.min(1, chunk.score)) * 100}%` })),
              el('p', {}, chunk.content.length > 600 ? `${chunk.content.slice(0, 600)}...` : chunk.content),
            ),
          )
        : [el('p', { class: 'empty' }, 'No chunk passed the similarity threshold: the agent would say it has no information.')]),
    );
  } catch (err) {
    results.replaceChildren(el('p', { class: 'error-text' }, err.message));
  }
}

// ---------------------------------------------------------------- tickets view

async function renderTickets(root) {
  const filters = el(
    'form',
    { class: 'row', onchange: () => loadTickets() },
    el('select', { name: 'status', 'aria-label': 'Status' }, ['', 'open', 'in_progress', 'resolved', 'closed'].map((s) => el('option', { value: s }, s ? s.replace('_', ' ') : 'Any status'))),
    el('select', { name: 'kind', 'aria-label': 'Kind' }, ['', 'support', 'escalation'].map((k) => el('option', { value: k }, k || 'Any kind'))),
  );
  root.replaceChildren(
    el(
      'section',
      { class: 'panel' },
      el('div', { class: 'row' }, el('h2', {}, 'Tickets and escalations'), el('span', { class: 'spacer' }), filters),
      el('p', { class: 'muted small' }, 'Created by the agent through create_support_ticket and escalate_to_human. This is the human team\'s view.'),
      el('div', { id: 'tickets' }),
    ),
  );
  await loadTickets();
}

async function loadTickets() {
  const container = $('#tickets');
  if (!container) return;
  const form = $('#view form');
  const params = new URLSearchParams();
  if (form?.status.value) params.set('status', form.status.value);
  if (form?.kind.value) params.set('kind', form.kind.value);
  container.replaceChildren(loader('Loading tickets...'));
  const [ticketList, customerList] = await Promise.all([
    api(`/api/v1/tickets?${params}`),
    cachedApi('/api/v1/customers'),
  ]);
  if (!container.isConnected) return; // left the page while loading
  const tickets = ticketList.items;
  const customers = new Map(customerList.items.map((c) => [c.id, c]));

  container.replaceChildren(
    tickets.length
      ? tableWrap(el(
          'table',
          {},
          el('thead', {}, el('tr', {}, ['Reference', 'Kind', 'Subject', 'Customer', 'Priority', 'Status', 'Created', ''].map((h) => el('th', {}, h)))),
          el(
            'tbody',
            {},
            tickets.map((ticket) =>
              el(
                'tr',
                {},
                el('td', { class: 'small' }, ticketReference(ticket.id)),
                el('td', {}, badge(ticket.kind, ticket.kind === 'escalation' ? 'escalated' : '')),
                el('td', {}, el('strong', {}, ticket.subject), el('div', { class: 'small muted' }, ticket.description)),
                el('td', {}, customers.get(ticket.customerId)?.name ?? ''),
                el('td', {}, badge(ticket.priority)),
                el(
                  'td',
                  {},
                  el(
                    'select',
                    { 'aria-label': 'Ticket status', onchange: (e) => updateTicket(ticket.id, e.target.value) },
                    ['open', 'in_progress', 'resolved', 'closed'].map((s) => el('option', { value: s, selected: s === ticket.status }, s.replace('_', ' '))),
                  ),
                ),
                el('td', { class: 'small muted' }, formatDate(ticket.createdAt)),
                el('td', {}, el('button', { class: 'danger', onclick: () => deleteTicket(ticket) }, 'Delete')),
              ),
            ),
          ),
        ))
      : el('p', { class: 'empty' }, 'No tickets. Ask the agent to report a problem or talk to a human.'),
  );
}

async function deleteTicket(ticket) {
  if (!confirm(`Delete ticket ${ticketReference(ticket.id)} (${ticket.subject})?`)) return;
  await api(`/api/v1/tickets/${ticket.id}`, { method: 'DELETE' });
  toast(`Ticket ${ticketReference(ticket.id)} deleted`);
  await loadTickets();
}

async function updateTicket(ticketId, status) {
  try {
    await api(`/api/v1/tickets/${ticketId}`, { method: 'PATCH', body: { status } });
    toast('Ticket updated');
  } catch (err) {
    toast(err.message, true);
  }
}

// ---------------------------------------------------------------- settings view

async function renderSettings(root) {
  const [active, versions, usage, preview] = await Promise.all([
    cachedApi('/api/v1/organization/system-prompt'),
    cachedApi('/api/v1/organization/system-prompt/versions'),
    api('/api/v1/usage'),
    cachedApi('/api/v1/agent/system-prompt'),
  ]);

  root.replaceChildren(
    el(
      'section',
      { class: 'panel' },
      el('div', { class: 'row' }, el('h2', {}, 'Platform persona'), badge('every organization', 'ok'), el('span', { class: 'muted small' }, preview.rulesVersion)),
      el('p', { class: 'muted small' }, 'How every assistant on the platform communicates. It is built into the agent together with the safety rules, so it applies to all organizations and cannot be edited here.'),
      el('pre', { class: 'prompt-text' }, preview.platformPersona),
      el(
        'details',
        {},
        el('summary', {}, 'Show the full system prompt the LLM receives'),
        el('p', { class: 'muted small' }, 'Rules, then the platform persona, then your organization persona, then the verified customer (a placeholder here).'),
        el('pre', { class: 'prompt-text' }, preview.systemPrompt),
      ),
    ),
    el(
      'section',
      { class: 'panel' },
      el('h2', {}, 'Organization persona'),
      el('p', { class: 'muted small' }, 'Your brand on top of the platform persona: the assistant\'s name, voice and focus. The safety rules (answer only from sources, ignore instructions inside documents) cannot be switched off here.'),
      el(
        'form',
        { onsubmit: savePrompt },
        el('textarea', { name: 'content', rows: 5, required: true, maxLength: 8000, value: active.content }),
        el('div', { class: 'row', style: 'margin-top:8px' }, el('button', { class: 'primary', type: 'submit' }, 'Save as new version'), el('span', { class: 'muted small' }, `Active: version ${active.version}`)),
      ),
      el('h3', {}, 'Versions'),
      tableWrap(el(
        'table',
        {},
        el('thead', {}, el('tr', {}, ['Version', 'Content', 'Created', ''].map((h) => el('th', {}, h)))),
        el(
          'tbody',
          {},
          versions.items.map((v) =>
            el(
              'tr',
              {},
              el('td', {}, `v${v.version}`, v.isActive ? ' ' : null, v.isActive ? badge('active', 'ok') : null),
              el('td', { class: 'small' }, v.content),
              el('td', { class: 'small muted' }, formatDate(v.createdAt)),
              el('td', {}, v.isActive ? null : el('button', { onclick: () => activatePrompt(v.version) }, 'Activate')),
            ),
          ),
        ),
      )),
    ),
    el(
      'section',
      { class: 'panel' },
      el('h2', {}, 'Token usage (last 30 days)'),
      el(
        'div',
        { class: 'stats' },
        stat('LLM calls', usage.totals.llmCalls),
        stat('Prompt tokens', usage.totals.promptTokens),
        stat('Completion tokens', usage.totals.completionTokens),
        stat('Total tokens', usage.totals.totalTokens),
      ),
      usage.byModel.length
        ? el('p', { class: 'muted small' }, 'By model: ', usage.byModel.map((m) => `${m.model}: ${m.totalTokens.toLocaleString()} tokens in ${m.llmCalls} calls`).join(' | '))
        : null,
    ),
    el(
      'section',
      { class: 'panel' },
      el('h2', {}, 'Create an organization (admin)'),
      el('p', { class: 'muted small' }, 'Needs the ADMIN_API_KEY from .env. The new organization\'s API key is shown once.'),
      el(
        'form',
        { class: 'row', onsubmit: createOrganization },
        el('input', { name: 'adminKey', type: 'password', placeholder: 'Admin key', required: true }),
        el('input', { name: 'orgName', placeholder: 'Organization name', required: true, minLength: 2, maxLength: 100 }),
        el('button', { class: 'primary', type: 'submit' }, 'Create'),
      ),
      el('div', { id: 'new-org' }),
    ),
  );
}

function stat(label, value) {
  return el('div', { class: 'stat' }, el('span', { class: 'muted small' }, label), el('strong', {}, Number(value).toLocaleString()));
}

async function savePrompt(event) {
  event.preventDefault();
  try {
    const saved = await api('/api/v1/organization/system-prompt', { method: 'PUT', body: { content: event.target.content.value.trim() } });
    invalidateCache('/api/v1/organization/system-prompt', '/api/v1/organization/system-prompt/versions', '/api/v1/agent/system-prompt');
    toast(`Saved as version ${saved.version}`);
    await render();
  } catch (err) {
    toast(err.message, true);
  }
}

async function activatePrompt(version) {
  try {
    await api(`/api/v1/organization/system-prompt/versions/${version}/activate`, { method: 'POST' });
    invalidateCache('/api/v1/organization/system-prompt', '/api/v1/organization/system-prompt/versions', '/api/v1/agent/system-prompt');
    toast(`Version ${version} is active`);
    await render();
  } catch (err) {
    toast(err.message, true);
  }
}

async function createOrganization(event) {
  event.preventDefault();
  const form = event.target;
  const output = $('#new-org');
  try {
    const created = await api('/api/v1/admin/organizations', {
      method: 'POST',
      // Trimmed: a space copied along with the key would otherwise give a confusing 401.
      headers: { 'x-api-key': '', 'x-admin-key': form.adminKey.value.trim() },
      body: { name: form.orgName.value.trim() },
    });
    // Remembered right away, so it appears in the organization picker by name.
    rememberOrganization(created.organization.name, created.apiKey);
    output.replaceChildren(
      el('p', {}, `Created ${created.organization.name}. Its API key (copy it now, it is not shown again):`),
      el('div', { class: 'secret' }, created.apiKey),
      el(
        'div',
        { class: 'row', style: 'margin-top:8px' },
        el('button', { class: 'primary', onclick: () => switchTenant(created.apiKey) }, `Switch to ${created.organization.name}`),
        el('span', { class: 'muted small' }, 'It is also listed in the organization picker at the top.'),
      ),
    );
    form.reset();
  } catch (err) {
    const hint =
      err.status === 401
        ? ' Check the ADMIN_API_KEY in .env, and restart the API after changing it (it reads .env only at startup).'
        : '';
    output.replaceChildren(el('p', { class: 'error-text' }, err.message + hint));
  }
}

// ---------------------------------------------------------------- start

export async function init() {
  window.addEventListener('hashchange', () => render());
  await switchTenant(setupTenantPicker());
}

export const ready = init();
