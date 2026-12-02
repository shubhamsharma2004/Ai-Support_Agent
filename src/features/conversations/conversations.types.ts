import type { Citation, conversations, messages, StoredToolCall } from '../../shared/db/schema.js';
import type { LlmUsage } from '../../shared/llm/chat.js';
import type { ToolUse } from '../agent/agent.types.js';

export type ConversationRow = typeof conversations.$inferSelect;
export type MessageRow = typeof messages.$inferSelect;
export type ConversationStatus = ConversationRow['status'];

export interface ConversationDto {
  id: string;
  customerId: string;
  title: string | null;
  status: ConversationStatus;
  createdAt: Date;
  updatedAt: Date;
}

export interface MessageDto {
  id: string;
  role: MessageRow['role'];
  content: string | null;
  toolCalls: StoredToolCall[] | null;
  toolName: string | null;
  citations: Citation[] | null;
  usage: LlmUsage | null;
  model: string | null;
  promptVersion: number | null;
  createdAt: Date;
}

export interface ConversationWithMessagesDto extends ConversationDto {
  summary: string | null;
  messages: MessageDto[];
}

export interface ChatReplyDto {
  conversationId: string;
  messageId: string;
  reply: string;
  citations: Citation[];
  toolsUsed: ToolUse[];
  usage: LlmUsage;
  escalated: boolean;
  conversationStatus: ConversationStatus;
}
