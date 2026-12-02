import {
  bigint,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { customers } from './commerce.js';
import { createdAt, id, updatedAt } from './common.js';
import { orgIdColumn } from './organizations.js';

export const conversationStatus = pgEnum('conversation_status', ['open', 'escalated', 'closed']);

export const conversations = pgTable(
  'conversations',
  {
    id: id(),
    orgId: orgIdColumn(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    title: text('title'),
    status: conversationStatus('status').notNull().default('open'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('conversations_org_customer_idx').on(t.orgId, t.customerId)],
);

// Same roles as the OpenAI chat format, so stored messages can be replayed to the LLM as-is.
export const messageRole = pgEnum('message_role', ['system', 'user', 'assistant', 'tool']);

/** A function call requested by the LLM, stored exactly as the API returned it. */
export interface StoredToolCall {
  id: string;
  name: string;
  arguments: string;
  /** Provider fields that must be replayed unchanged (e.g. Gemini thought signatures). */
  extra?: Record<string, unknown>;
}

export interface Citation {
  documentId: string;
  documentName: string;
  chunkId: string;
  score: number;
}

export const messages = pgTable(
  'messages',
  {
    id: id(),
    // Strict insertion order. created_at can't be used for ordering: every message saved
    // in one transaction (tool call, tool result, reply) gets the same timestamp.
    seq: bigint('seq', { mode: 'number' }).generatedAlwaysAsIdentity(),
    orgId: orgIdColumn(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    role: messageRole('role').notNull(),
    // Null when an assistant turn only contains tool calls.
    content: text('content'),
    toolCalls: jsonb('tool_calls').$type<StoredToolCall[]>(),
    // Set on role = 'tool' rows: which tool call this result answers.
    toolCallId: text('tool_call_id'),
    toolName: text('tool_name'),
    citations: jsonb('citations').$type<Citation[]>(),
    // Token usage per LLM call, for cost tracking and per-tenant usage reports.
    model: text('model'),
    promptTokens: integer('prompt_tokens'),
    completionTokens: integer('completion_tokens'),
    totalTokens: integer('total_tokens'),
    // Which version of the org's system prompt produced this assistant message.
    promptVersion: integer('prompt_version'),
    createdAt: createdAt(),
  },
  (t) => [index('messages_conversation_seq_idx').on(t.conversationId, t.seq)],
);

/**
 * Rolling summary of older messages. Only the latest row is used; older rows are kept
 * as history. last_message_id marks where the summary ends, so newer messages are sent raw.
 */
export const conversationSummaries = pgTable(
  'conversation_summaries',
  {
    id: id(),
    orgId: orgIdColumn(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    summary: text('summary').notNull(),
    lastMessageId: uuid('last_message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    messageCount: integer('message_count').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('conversation_summaries_conversation_idx').on(t.conversationId, t.createdAt)],
);

// One table for normal tickets and human escalations: both are "work for a human agent".
export const ticketKind = pgEnum('ticket_kind', ['support', 'escalation']);
export const ticketStatus = pgEnum('ticket_status', ['open', 'in_progress', 'resolved', 'closed']);
export const ticketPriority = pgEnum('ticket_priority', ['low', 'medium', 'high', 'urgent']);

export const tickets = pgTable(
  'tickets',
  {
    id: id(),
    orgId: orgIdColumn(),
    // Tickets outlive the chat that created them, so these are set to null on delete.
    conversationId: uuid('conversation_id').references(() => conversations.id, {
      onDelete: 'set null',
    }),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    kind: ticketKind('kind').notNull(),
    subject: text('subject').notNull(),
    description: text('description').notNull(),
    priority: ticketPriority('priority').notNull().default('medium'),
    status: ticketStatus('status').notNull().default('open'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('tickets_org_status_idx').on(t.orgId, t.status)],
);

// pending = claimed and running; failed executions may be claimed again.
export const toolExecutionStatus = pgEnum('tool_execution_status', [
  'pending',
  'succeeded',
  'failed',
]);

/**
 * Log of side-effecting tool calls. The unique idempotency key (conversation + tool +
 * normalized args hash) means an LLM that repeats a call, or a retried request,
 * gets the stored result back instead of creating a second ticket.
 */
export const toolExecutions = pgTable(
  'tool_executions',
  {
    id: id(),
    orgId: orgIdColumn(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    toolName: text('tool_name').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    args: jsonb('args').notNull(),
    result: jsonb('result'),
    status: toolExecutionStatus('status').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [unique('tool_executions_org_key_unique').on(t.orgId, t.idempotencyKey)],
);
