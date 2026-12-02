import type { z } from 'zod';
import { conversationParams, createConversationBody, listConversationsQuery, sendMessageBody, updateConversationBody } from '../features/conversations/conversations.schema.js';
import { createCustomerBody, createOrderBody, customerParams, listCustomersQuery } from '../features/customers/customers.schema.js';
import { documentParams, knowledgeBaseParams as documentsKbParams, listDocumentsQuery } from '../features/documents/documents.schema.js';
import { createKnowledgeBaseBody, knowledgeBaseParams, updateKnowledgeBaseBody } from '../features/knowledge-bases/knowledge-bases.schema.js';
import { createOrganizationBody, promptVersionParams, updateSystemPromptBody } from '../features/organizations/organizations.schema.js';
import { searchBody } from '../features/retrieval/retrieval.schema.js';
import { listTicketsQuery, ticketParams, updateTicketBody } from '../features/tickets/tickets.schema.js';
import { usageQuery } from '../features/usage/usage.schema.js';

/**
 * One entry per endpoint, pointing at the same Zod schemas the routes validate with.
 * The OpenAPI document (/docs) and the Postman collection are generated from this list,
 * so the documentation can't drift from what the API actually accepts.
 */
export interface Endpoint {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  /** Express-style path, e.g. /api/v1/knowledge-bases/:kbId */
  path: string;
  tag: string;
  summary: string;
  description?: string;
  auth: 'none' | 'admin' | 'tenant';
  params?: z.ZodObject;
  query?: z.ZodType;
  body?: z.ZodType;
  /** multipart/form-data upload with a `file` field */
  upload?: boolean;
  /** Example request body (also used in the Postman collection). */
  example?: unknown;
  responses: Record<number, string>;
  /** Postman: store response fields in collection variables, e.g. { kbId: 'id' }. */
  captures?: Record<string, string>;
  /** Response is a Server-Sent Events stream. */
  stream?: boolean;
}

const common = { 401: 'Missing or invalid API key', 400: 'Validation error' };

export const API_CATALOG: Endpoint[] = [
  // --- Health ---
  { method: 'get', path: '/health', tag: 'Health', summary: 'Liveness check', auth: 'none', responses: { 200: 'Process is up' } },
  { method: 'get', path: '/health/ready', tag: 'Health', summary: 'Readiness check (Postgres and Redis)', auth: 'none', responses: { 200: 'Ready', 503: 'A dependency is down' } },

  // --- Admin ---
  {
    method: 'post', path: '/api/v1/admin/organizations', tag: 'Admin', auth: 'admin',
    summary: 'Create an organization (tenant)',
    description: 'Returns the organization and its API key. The key is shown only once.',
    body: createOrganizationBody,
    example: { name: 'My Shop', systemPrompt: 'You are Max, the friendly assistant of My Shop.' },
    responses: { 201: 'Created; includes apiKey', 409: 'Slug already taken', ...common },
  },
  { method: 'get', path: '/api/v1/admin/organizations', tag: 'Admin', auth: 'admin', summary: 'List organizations', responses: { 200: 'Organizations', 401: common[401] } },

  // --- Organization ---
  { method: 'get', path: '/api/v1/organization', tag: 'Organization', auth: 'tenant', summary: 'The calling organization', responses: { 200: 'Organization', 401: common[401] } },
  { method: 'get', path: '/api/v1/organization/system-prompt', tag: 'Organization', auth: 'tenant', summary: 'Active system prompt (persona)', responses: { 200: 'Active prompt version', 401: common[401] } },
  {
    method: 'put', path: '/api/v1/organization/system-prompt', tag: 'Organization', auth: 'tenant',
    summary: 'Save a new system prompt version and activate it',
    body: updateSystemPromptBody,
    example: { content: 'You are Gizmo, the upbeat assistant of Acme Gadgets. Keep answers short.' },
    responses: { 201: 'New active version', ...common },
  },
  { method: 'get', path: '/api/v1/organization/system-prompt/versions', tag: 'Organization', auth: 'tenant', summary: 'All prompt versions, newest first', responses: { 200: 'Versions', 401: common[401] } },
  {
    method: 'post', path: '/api/v1/organization/system-prompt/versions/:version/activate', tag: 'Organization', auth: 'tenant',
    summary: 'Roll back to an earlier prompt version', params: promptVersionParams,
    responses: { 200: 'Activated version', 404: 'Version not found', ...common },
  },

  // --- Knowledge bases ---
  {
    method: 'post', path: '/api/v1/knowledge-bases', tag: 'Knowledge bases', auth: 'tenant',
    summary: 'Create a knowledge base', body: createKnowledgeBaseBody,
    example: { name: 'Help Center', description: 'Public policies and FAQ' },
    responses: { 201: 'Created', 409: 'Name already used in this org', ...common }, captures: { kbId: 'id' },
  },
  { method: 'get', path: '/api/v1/knowledge-bases', tag: 'Knowledge bases', auth: 'tenant', summary: 'List knowledge bases', responses: { 200: 'Knowledge bases', 401: common[401] } },
  { method: 'get', path: '/api/v1/knowledge-bases/:kbId', tag: 'Knowledge bases', auth: 'tenant', summary: 'Get a knowledge base', params: knowledgeBaseParams, responses: { 200: 'Knowledge base', 404: 'Not found', ...common } },
  {
    method: 'patch', path: '/api/v1/knowledge-bases/:kbId', tag: 'Knowledge bases', auth: 'tenant',
    summary: 'Rename or change the description', params: knowledgeBaseParams, body: updateKnowledgeBaseBody,
    example: { description: 'Policies, shipping and warranty' },
    responses: { 200: 'Updated', 404: 'Not found', 409: 'Name already used', ...common },
  },
  { method: 'delete', path: '/api/v1/knowledge-bases/:kbId', tag: 'Knowledge bases', auth: 'tenant', summary: 'Delete a knowledge base with its documents, chunks and files', params: knowledgeBaseParams, responses: { 204: 'Deleted', 404: 'Not found', ...common } },

  // --- Documents ---
  {
    method: 'post', path: '/api/v1/knowledge-bases/:kbId/documents', tag: 'Documents', auth: 'tenant',
    summary: 'Upload a PDF or TXT document',
    description: 'multipart/form-data with a `file` field. Returns 202: processing continues in the background worker.',
    params: documentsKbParams, upload: true,
    responses: { 202: 'Stored and queued (status pending)', 409: 'Same file already in this knowledge base', 413: 'File too large', 415: 'Not a PDF or UTF-8 text file', 503: 'Processing queue unavailable', ...common },
    captures: { documentId: 'id' },
  },
  { method: 'get', path: '/api/v1/knowledge-bases/:kbId/documents', tag: 'Documents', auth: 'tenant', summary: 'List documents', params: documentsKbParams, query: listDocumentsQuery, responses: { 200: 'Documents', 404: 'Knowledge base not found', ...common } },
  { method: 'get', path: '/api/v1/knowledge-bases/:kbId/documents/:documentId', tag: 'Documents', auth: 'tenant', summary: 'Get a document and its processing status', params: documentParams, responses: { 200: 'Document', 404: 'Not found', ...common } },
  { method: 'get', path: '/api/v1/knowledge-bases/:kbId/documents/:documentId/chunks', tag: 'Documents', auth: 'tenant', summary: 'The extracted text as stored chunks, in order (what the agent searches)', params: documentParams, responses: { 200: '{ items: [{ id, chunkIndex, content, tokenCount }] }', 404: 'Not found', ...common } },
  { method: 'get', path: '/api/v1/knowledge-bases/:kbId/documents/:documentId/file', tag: 'Documents', auth: 'tenant', summary: 'Download the original uploaded file', params: documentParams, responses: { 200: 'The file (application/pdf or text/plain)', 404: 'Not found, or the file is no longer stored', ...common } },
  { method: 'delete', path: '/api/v1/knowledge-bases/:kbId/documents/:documentId', tag: 'Documents', auth: 'tenant', summary: 'Delete a document, its chunks and its file', params: documentParams, responses: { 204: 'Deleted', 404: 'Not found', ...common } },
  { method: 'post', path: '/api/v1/knowledge-bases/:kbId/documents/:documentId/reindex', tag: 'Documents', auth: 'tenant', summary: 'Process a document again', params: documentParams, responses: { 202: 'Queued again', 404: 'Not found', 503: 'Processing queue unavailable', ...common } },

  // --- Retrieval ---
  {
    method: 'post', path: '/api/v1/retrieval/search', tag: 'Retrieval', auth: 'tenant',
    summary: 'Semantic search over the knowledge bases (with scores)',
    body: searchBody, example: { query: 'Can I return an opened item?', topK: 3 },
    responses: { 200: '{ found, chunks[] } sorted by score', ...common },
  },

  // --- Customers ---
  { method: 'get', path: '/api/v1/customers', tag: 'Customers', auth: 'tenant', summary: 'List customers', query: listCustomersQuery, responses: { 200: 'Customers', ...common } },
  {
    method: 'post', path: '/api/v1/customers', tag: 'Customers', auth: 'tenant',
    summary: 'Add a customer (mock shop data)', body: createCustomerBody,
    example: { name: 'Rohan Mehta', email: 'rohan.mehta@example.com', phone: '+91-98200-00001' },
    responses: { 201: 'Customer', 409: 'Email already used in this org', ...common }, captures: { customerId: 'id' },
  },
  {
    method: 'post', path: '/api/v1/customers/:customerId/orders', tag: 'Customers', auth: 'tenant',
    summary: 'Add an order for a customer (mock shop data)', params: customerParams, body: createOrderBody,
    example: {
      orderNumber: 'GE-5001',
      status: 'shipped',
      currency: 'INR',
      items: [{ name: 'Smart TV 55 inch', quantity: 1, unitPriceCents: 4_299_900 }],
      carrier: 'Delhivery',
      trackingNumber: 'DLV123456789',
      estimatedDelivery: '2026-12-20',
    },
    responses: { 201: 'Order (total computed from items)', 404: 'Customer not found', 409: 'Order number already used in this org', ...common },
  },
  { method: 'get', path: '/api/v1/customers/:customerId', tag: 'Customers', auth: 'tenant', summary: 'A customer with their orders', params: customerParams, responses: { 200: 'Customer with orders', 404: 'Not found', ...common } },

  // --- Conversations ---
  {
    method: 'post', path: '/api/v1/conversations', tag: 'Conversations', auth: 'tenant',
    summary: 'Start a conversation for a customer', body: createConversationBody,
    example: { customerId: '{{customerId}}' },
    responses: { 201: 'Conversation', 404: 'Customer not found', ...common }, captures: { conversationId: 'id' },
  },
  { method: 'get', path: '/api/v1/conversations', tag: 'Conversations', auth: 'tenant', summary: 'List conversations', query: listConversationsQuery, responses: { 200: 'Conversations', ...common } },
  { method: 'get', path: '/api/v1/conversations/:conversationId', tag: 'Conversations', auth: 'tenant', summary: 'A conversation with all messages and its summary', params: conversationParams, responses: { 200: 'Conversation', 404: 'Not found', ...common } },
  {
    method: 'patch', path: '/api/v1/conversations/:conversationId', tag: 'Conversations', auth: 'tenant',
    summary: 'Close or reopen a conversation', params: conversationParams, body: updateConversationBody,
    example: { status: 'closed' }, responses: { 200: 'Conversation', 404: 'Not found', ...common },
  },
  { method: 'delete', path: '/api/v1/conversations/:conversationId', tag: 'Conversations', auth: 'tenant', summary: 'Delete a conversation with its messages and memory (its tickets are kept)', params: conversationParams, responses: { 204: 'Deleted', 404: 'Not found', ...common } },
  {
    method: 'post', path: '/api/v1/conversations/:conversationId/messages', tag: 'Conversations', auth: 'tenant',
    summary: 'Chat: send a message and get the agent reply',
    description: 'Runs the agent loop (tool calls, knowledge base search) and returns { reply, citations, toolsUsed, usage, escalated }. Rate limited.',
    params: conversationParams, body: sendMessageBody, example: { message: 'Where is my order ORD-1002?' },
    responses: { 200: 'Agent reply', 404: 'Conversation not found', 409: 'Conversation closed', 429: 'Rate limited', 502: 'LLM providers unavailable', ...common },
  },
  {
    method: 'post', path: '/api/v1/conversations/:conversationId/messages/stream', tag: 'Conversations', auth: 'tenant',
    summary: 'Chat with streaming (Server-Sent Events)',
    description: 'Events: tool_call, tool_result, delta (text pieces), then done (same body as the non-streaming endpoint) or error.',
    params: conversationParams, body: sendMessageBody, example: { message: 'How long is the warranty?' }, stream: true,
    responses: { 200: 'text/event-stream', 404: 'Conversation not found', 409: 'Conversation closed', 429: 'Rate limited', ...common },
  },

  // --- Tickets ---
  { method: 'get', path: '/api/v1/tickets', tag: 'Tickets', auth: 'tenant', summary: 'Support tickets and escalations', query: listTicketsQuery, responses: { 200: 'Tickets', ...common } },
  { method: 'get', path: '/api/v1/tickets/:ticketId', tag: 'Tickets', auth: 'tenant', summary: 'One ticket', params: ticketParams, responses: { 200: 'Ticket', 404: 'Not found', ...common } },
  { method: 'delete', path: '/api/v1/tickets/:ticketId', tag: 'Tickets', auth: 'tenant', summary: 'Delete a ticket', params: ticketParams, responses: { 204: 'Deleted', 404: 'Not found', ...common } },
  {
    method: 'patch', path: '/api/v1/tickets/:ticketId', tag: 'Tickets', auth: 'tenant',
    summary: 'Update a ticket status', params: ticketParams, body: updateTicketBody,
    example: { status: 'resolved' }, responses: { 200: 'Ticket', 404: 'Not found', ...common },
  },

  // --- Tools and usage ---
  { method: 'get', path: '/api/v1/tools', tag: 'Tools', auth: 'tenant', summary: 'Tool definitions sent to the LLM', responses: { 200: 'Tools', 401: common[401] } },
  { method: 'get', path: '/api/v1/agent/system-prompt', tag: 'Tools', auth: 'tenant', summary: 'The full system prompt the LLM receives (rules, platform persona, organization persona)', responses: { 200: '{ rulesVersion, organizationPromptVersion, platformPersona, organizationPersona, systemPrompt }', 401: common[401] } },
  { method: 'get', path: '/api/v1/usage', tag: 'Usage', auth: 'tenant', summary: 'Token usage totals, by model and by day', query: usageQuery, responses: { 200: 'Usage report', ...common } },
];
