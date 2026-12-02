import { and, asc, desc, eq, gt } from 'drizzle-orm';
import { db } from '../../shared/db/client.js';
import { conversations, conversationSummaries, messages } from '../../shared/db/schema.js';
import type { ConversationRow, ConversationStatus, MessageRow } from './conversations.types.js';

const scoped = (orgId: string, conversationId: string) =>
  and(eq(conversations.orgId, orgId), eq(conversations.id, conversationId));

export interface LatestSummary {
  summary: string;
  messageCount: number;
  /** seq of the last message the summary covers; newer messages are sent raw. */
  lastMessageSeq: number;
}

export const conversationsRepository = {
  async insert(values: typeof conversations.$inferInsert): Promise<ConversationRow> {
    const [row] = await db.insert(conversations).values(values).returning();
    if (!row) throw new Error('insert into conversations returned no row');
    return row;
  },

  async list(orgId: string, customerId?: string): Promise<ConversationRow[]> {
    return db
      .select()
      .from(conversations)
      .where(
        and(
          eq(conversations.orgId, orgId),
          customerId ? eq(conversations.customerId, customerId) : undefined,
        ),
      )
      .orderBy(desc(conversations.updatedAt));
  },

  async findById(orgId: string, conversationId: string): Promise<ConversationRow | undefined> {
    const [row] = await db.select().from(conversations).where(scoped(orgId, conversationId));
    return row;
  },

  async updateStatus(
    orgId: string,
    conversationId: string,
    status: ConversationStatus,
  ): Promise<ConversationRow | undefined> {
    const [row] = await db
      .update(conversations)
      .set({ status })
      .where(scoped(orgId, conversationId))
      .returning();
    return row;
  },

  /**
   * Deletes the conversation; messages, summaries and tool executions go with it
   * (ON DELETE CASCADE). Tickets stay, with conversation_id set to null.
   */
  async delete(orgId: string, conversationId: string): Promise<boolean> {
    const deleted = await db
      .delete(conversations)
      .where(scoped(orgId, conversationId))
      .returning({ id: conversations.id });
    return deleted.length > 0;
  },

  /** All messages, oldest first. seq (not created_at) gives the true order. */
  async listMessages(orgId: string, conversationId: string, afterSeq = 0): Promise<MessageRow[]> {
    return db
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.orgId, orgId),
          eq(messages.conversationId, conversationId),
          gt(messages.seq, afterSeq),
        ),
      )
      .orderBy(asc(messages.seq));
  },

  async latestSummary(orgId: string, conversationId: string): Promise<LatestSummary | undefined> {
    const [row] = await db
      .select({
        summary: conversationSummaries.summary,
        messageCount: conversationSummaries.messageCount,
        lastMessageSeq: messages.seq,
      })
      .from(conversationSummaries)
      .innerJoin(messages, eq(messages.id, conversationSummaries.lastMessageId))
      .where(
        and(
          eq(conversationSummaries.orgId, orgId),
          eq(conversationSummaries.conversationId, conversationId),
        ),
      )
      .orderBy(desc(messages.seq))
      .limit(1);
    return row;
  },

  async insertSummary(values: typeof conversationSummaries.$inferInsert): Promise<void> {
    await db.insert(conversationSummaries).values(values);
  },

  /**
   * Stores one chat turn (user message, tool calls, tool results, reply) and updates the
   * conversation, all in one transaction: the history never contains half a turn, which
   * would break the tool call / tool result pairing the LLM API requires.
   */
  async saveTurn(params: {
    orgId: string;
    conversationId: string;
    messages: Omit<typeof messages.$inferInsert, 'orgId' | 'conversationId'>[];
    conversationChanges: Partial<Pick<ConversationRow, 'status' | 'title'>>;
  }): Promise<{ messages: MessageRow[]; conversation: ConversationRow }> {
    return db.transaction(async (tx) => {
      const inserted: MessageRow[] = [];
      // One insert per message, in order, so seq follows the order of the turn.
      for (const message of params.messages) {
        const [row] = await tx
          .insert(messages)
          .values({ ...message, orgId: params.orgId, conversationId: params.conversationId })
          .returning();
        inserted.push(row!);
      }
      const [conversation] = await tx
        .update(conversations)
        // Setting updatedAt explicitly also bumps it when nothing else changes.
        .set({ ...params.conversationChanges, updatedAt: new Date() })
        .where(scoped(params.orgId, params.conversationId))
        .returning();
      if (!conversation) throw new Error('conversation disappeared while saving a turn');
      return { messages: inserted, conversation };
    });
  },
};
