import { and, asc, eq, gte, isNotNull, lte, sql, type SQL } from 'drizzle-orm';
import { db } from '../../shared/db/client.js';
import { messages } from '../../shared/db/schema.js';
import type { UsageTotals } from './usage.types.js';

// Usage is read straight from the messages table: every assistant message stores the
// token usage of the LLM call that produced it, so there is no separate counter to drift.

const totals = {
  llmCalls: sql<number>`count(*)::int`,
  promptTokens: sql<number>`coalesce(sum(${messages.promptTokens}), 0)::int`,
  completionTokens: sql<number>`coalesce(sum(${messages.completionTokens}), 0)::int`,
  totalTokens: sql<number>`coalesce(sum(${messages.totalTokens}), 0)::int`,
};

function filter(orgId: string, from: Date, to: Date): SQL | undefined {
  return and(
    eq(messages.orgId, orgId),
    isNotNull(messages.totalTokens),
    gte(messages.createdAt, from),
    lte(messages.createdAt, to),
  );
}

export const usageRepository = {
  async totals(orgId: string, from: Date, to: Date): Promise<UsageTotals> {
    const [row] = await db.select(totals).from(messages).where(filter(orgId, from, to));
    return row ?? { llmCalls: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  },

  async byModel(orgId: string, from: Date, to: Date) {
    const model = sql<string>`coalesce(${messages.model}, 'unknown')`;
    return db
      .select({ model, ...totals })
      .from(messages)
      .where(filter(orgId, from, to))
      .groupBy(model)
      .orderBy(asc(model));
  },

  async byDay(orgId: string, from: Date, to: Date) {
    const day = sql<string>`to_char(date_trunc('day', ${messages.createdAt} at time zone 'UTC'), 'YYYY-MM-DD')`;
    return db
      .select({ day, ...totals })
      .from(messages)
      .where(filter(orgId, from, to))
      .groupBy(day)
      .orderBy(asc(day));
  },
};
