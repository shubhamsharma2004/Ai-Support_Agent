import type { z } from 'zod';
import type { Citation } from '../../shared/db/schema.js';

/**
 * Who and where a tool runs for. It comes from the authenticated request, never from
 * the LLM, so the model can't make a tool act for another org or customer.
 */
export interface ToolContext {
  orgId: string;
  conversationId: string;
  customerId: string;
  knowledgeBaseIds?: string[] | undefined;
}

/** What a handler returns: data for the model plus side information for the agent. */
export interface ToolHandlerResult {
  data: unknown;
  citations?: Citation[];
  /** The conversation was handed to a human. */
  escalated?: boolean;
}

export interface ToolDefinition<S extends z.ZodObject = z.ZodObject> {
  name: string;
  /** Read by the LLM to decide when to call the tool, so it is written for the model. */
  description: string;
  schema: S;
  /**
   * true = the tool has a side effect (creates a ticket) and repeated identical calls in the
   * same conversation must run it only once, guarded by an idempotency key.
   */
  idempotent: boolean;
  handler: (args: z.output<S>, context: ToolContext) => Promise<ToolHandlerResult>;
}

/** The JSON sent back to the LLM as the tool message content. */
export type ToolOutput =
  | { ok: true; data: unknown }
  | { ok: false; error: { code: string; message: string; details?: unknown } };

export interface ToolExecution {
  toolCallId: string;
  name: string;
  ok: boolean;
  /** The stored result of an earlier identical call was returned; nothing ran again. */
  deduplicated: boolean;
  output: ToolOutput;
  citations: Citation[];
  escalated: boolean;
}
