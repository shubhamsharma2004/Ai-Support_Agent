import { env } from '../../config/env.js';
import { ConflictError, NotFoundError } from '../../shared/errors/index.js';
import type { ChatMessage, LlmClient } from '../../shared/llm/chat.js';
import { getLlmClient } from '../../shared/llm/providers.js';
import { logger } from '../../shared/logger/logger.js';
import { agentService, type Agent } from '../agent/agent.service.js';
import type { AgentEvent } from '../agent/agent.types.js';
import { customersService } from '../customers/customers.service.js';
import { organizationsService } from '../organizations/organizations.service.js';
import { summarizeMessages, toChatMessages, windowStart } from './conversations.memory.js';
import { conversationsRepository as repo } from './conversations.repository.js';
import type { CreateConversationInput } from './conversations.schema.js';
import type {
  ChatReplyDto,
  ConversationDto,
  ConversationRow,
  ConversationStatus,
  ConversationWithMessagesDto,
  MessageDto,
  MessageRow,
} from './conversations.types.js';

const TITLE_LENGTH = 80;

function toConversationDto(row: ConversationRow): ConversationDto {
  return {
    id: row.id,
    customerId: row.customerId,
    title: row.title,
    status: row.status,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toMessageDto(row: MessageRow): MessageDto {
  return {
    id: row.id,
    role: row.role,
    content: row.content,
    toolCalls: row.toolCalls,
    toolName: row.toolName,
    citations: row.citations,
    usage:
      row.totalTokens === null
        ? null
        : {
            promptTokens: row.promptTokens ?? 0,
            completionTokens: row.completionTokens ?? 0,
            totalTokens: row.totalTokens,
          },
    model: row.model,
    promptVersion: row.promptVersion,
    createdAt: row.createdAt,
  };
}

const notFound = () => new NotFoundError('Conversation not found');

export interface ConversationsDeps {
  agent: Agent;
  getLlm: () => LlmClient;
  memoryWindow: number;
  summaryTrigger: number;
}

export function createConversationsService(deps: ConversationsDeps) {
  async function getOwned(orgId: string, conversationId: string): Promise<ConversationRow> {
    const row = await repo.findById(orgId, conversationId);
    if (!row) throw notFound();
    return row;
  }

  /**
   * Builds the memory for the next turn: the latest summary plus the messages after it.
   *
   * Messages are sent raw until more than `summaryTrigger` of them pile up. Then everything
   * except the last `memoryWindow` messages is folded into the summary (with one LLM call),
   * so the context stays bounded however long the conversation runs, and nothing is dropped
   * without first being summarized.
   * A failed summarization doesn't fail the chat: that turn uses the recent window only,
   * and the next turn tries to summarize again.
   */
  async function loadMemory(
    orgId: string,
    conversationId: string,
  ): Promise<{ summary: string | null; history: ChatMessage[] }> {
    const latest = await repo.latestSummary(orgId, conversationId);
    const previousSummary = latest?.summary ?? null;
    const unsummarized = await repo.listMessages(orgId, conversationId, latest?.lastMessageSeq ?? 0);

    if (unsummarized.length <= deps.summaryTrigger) {
      return { summary: previousSummary, history: toChatMessages(unsummarized) };
    }

    const start = windowStart(unsummarized, deps.memoryWindow);
    const older = unsummarized.slice(0, start);
    const recent = toChatMessages(unsummarized.slice(start));
    if (older.length === 0) return { summary: previousSummary, history: recent };

    try {
      const summary = await summarizeMessages(deps.getLlm(), previousSummary, older);
      await repo.insertSummary({
        orgId,
        conversationId,
        summary,
        lastMessageId: older.at(-1)!.id,
        messageCount: (latest?.messageCount ?? 0) + older.length,
      });
      logger.info({ orgId, conversationId, folded: older.length }, 'conversation summarized');
      return { summary, history: recent };
    } catch (err) {
      logger.warn({ err, orgId, conversationId }, 'summarization failed, using the recent window only');
      return { summary: previousSummary, history: recent };
    }
  }

  return {
    async create(orgId: string, input: CreateConversationInput): Promise<ConversationDto> {
      await customersService.get(orgId, input.customerId); // 404 unless the customer is in this org
      const row = await repo.insert({ orgId, customerId: input.customerId, title: input.title ?? null });
      return toConversationDto(row);
    },

    async list(orgId: string, customerId?: string): Promise<ConversationDto[]> {
      const rows = await repo.list(orgId, customerId);
      return rows.map(toConversationDto);
    },

    async get(orgId: string, conversationId: string): Promise<ConversationWithMessagesDto> {
      const row = await getOwned(orgId, conversationId);
      const [messages, summary] = await Promise.all([
        repo.listMessages(orgId, conversationId),
        repo.latestSummary(orgId, conversationId),
      ]);
      return {
        ...toConversationDto(row),
        summary: summary?.summary ?? null,
        messages: messages.map(toMessageDto),
      };
    },

    async updateStatus(
      orgId: string,
      conversationId: string,
      status: ConversationStatus,
    ): Promise<ConversationDto> {
      const row = await repo.updateStatus(orgId, conversationId, status);
      if (!row) throw notFound();
      return toConversationDto(row);
    },

    async delete(orgId: string, conversationId: string): Promise<void> {
      const deleted = await repo.delete(orgId, conversationId);
      if (!deleted) throw notFound();
    },

    /** Throws 404/409 unless the conversation exists in this org and accepts messages. */
    async assertCanChat(orgId: string, conversationId: string): Promise<ConversationRow> {
      const conversation = await getOwned(orgId, conversationId);
      if (conversation.status === 'closed') {
        throw new ConflictError('This conversation is closed; start a new one');
      }
      return conversation;
    },

    /**
     * One chat turn: load memory -> run the agent -> store the whole turn atomically.
     * Nothing is stored if the agent fails (e.g. every LLM provider is down), so the
     * client can simply retry the same message. `onEvent` receives streaming progress.
     */
    async sendMessage(
      orgId: string,
      conversationId: string,
      message: string,
      knowledgeBaseIds?: string[],
      onEvent?: (event: AgentEvent) => void,
    ): Promise<ChatReplyDto> {
      const conversation = await this.assertCanChat(orgId, conversationId);

      const [organization, prompt, customer, memory] = await Promise.all([
        organizationsService.getById(orgId),
        organizationsService.getActivePrompt(orgId),
        customersService.get(orgId, conversation.customerId),
        loadMemory(orgId, conversationId),
      ]);

      const result = await deps.agent.run(
        {
          orgId,
          orgName: organization.name,
          conversationId,
          customer: { id: customer.id, name: customer.name, email: customer.email },
          systemPrompt: { content: prompt.content, version: prompt.version },
          summary: memory.summary,
          history: memory.history,
          userMessage: message,
          knowledgeBaseIds,
        },
        onEvent ? { onEvent } : {},
      );

      const { messages: saved, conversation: updated } = await repo.saveTurn({
        orgId,
        conversationId,
        messages: [
          { role: 'user', content: message },
          ...result.steps.map((step) => ({
            role: step.role,
            content: step.content,
            toolCalls: step.toolCalls ?? null,
            toolCallId: step.toolCallId ?? null,
            toolName: step.toolName ?? null,
            citations: step.citations ?? null,
            model: step.model ?? null,
            promptTokens: step.usage?.promptTokens ?? null,
            completionTokens: step.usage?.completionTokens ?? null,
            totalTokens: step.usage?.totalTokens ?? null,
            promptVersion: step.promptVersion ?? null,
          })),
        ],
        conversationChanges: {
          ...(result.escalated ? { status: 'escalated' as const } : {}),
          ...(conversation.title ? {} : { title: message.slice(0, TITLE_LENGTH) }),
        },
      });

      // Token usage per turn, for cost monitoring; per-message usage is also in the database.
      logger.info(
        {
          orgId,
          conversationId,
          usage: result.usage,
          iterations: result.iterations,
          toolsUsed: result.toolsUsed.map((t) => t.name),
          escalated: result.escalated,
          flags: result.flags,
        },
        'chat turn completed',
      );

      return {
        conversationId,
        messageId: saved.at(-1)!.id,
        reply: result.reply,
        citations: result.citations,
        toolsUsed: result.toolsUsed,
        usage: result.usage,
        escalated: result.escalated,
        conversationStatus: updated.status,
      };
    },
  };
}

export const conversationsService = createConversationsService({
  agent: agentService,
  getLlm: getLlmClient,
  memoryWindow: env.MEMORY_WINDOW_MESSAGES,
  summaryTrigger: env.SUMMARY_TRIGGER_MESSAGES,
});
