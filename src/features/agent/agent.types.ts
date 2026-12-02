import type { Citation, StoredToolCall } from '../../shared/db/schema.js';
import type { ChatMessage, LlmUsage } from '../../shared/llm/chat.js';

export interface AgentCustomer {
  id: string;
  name: string;
  email: string;
}

export interface AgentInput {
  orgId: string;
  orgName: string;
  conversationId: string;
  customer: AgentCustomer;
  /** The org's active, versioned persona prompt. */
  systemPrompt: { content: string; version: number };
  /** Summary of older messages that are no longer sent raw (conversation memory). */
  summary?: string | null | undefined;
  /** Recent messages, already in chat format (including earlier tool calls and results). */
  history: ChatMessage[];
  userMessage: string;
  knowledgeBaseIds?: string[] | undefined;
}

/** One message the agent produced during a turn, to be stored by the conversations feature. */
export interface AgentStep {
  role: 'assistant' | 'tool';
  content: string | null;
  toolCalls?: StoredToolCall[];
  toolCallId?: string;
  toolName?: string;
  citations?: Citation[];
  model?: string;
  usage?: LlmUsage;
  promptVersion?: number;
}

/** Progress events for streaming clients (Server-Sent Events). */
export type AgentEvent =
  | { type: 'tool_call'; name: string }
  | { type: 'tool_result'; name: string; ok: boolean }
  | { type: 'delta'; text: string };

export interface AgentRunOptions {
  onEvent?: (event: AgentEvent) => void;
}

export interface ToolUse {
  name: string;
  ok: boolean;
  deduplicated: boolean;
}

export interface AgentResult {
  reply: string;
  citations: Citation[];
  toolsUsed: ToolUse[];
  /** Tokens summed over every LLM call in this turn. */
  usage: LlmUsage;
  /** Assistant tool-call messages, tool results and the final reply, in order. */
  steps: AgentStep[];
  escalated: boolean;
  promptVersion: number;
  iterations: number;
  /** Guardrail observations, e.g. "possible_prompt_injection". */
  flags: string[];
}
