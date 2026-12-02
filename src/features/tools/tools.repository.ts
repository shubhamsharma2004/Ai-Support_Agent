import { and, eq, lt, or } from 'drizzle-orm';
import { db } from '../../shared/db/client.js';
import { toolExecutions } from '../../shared/db/schema.js';

type ToolExecutionRow = typeof toolExecutions.$inferSelect;

// A "pending" claim older than this belongs to a request that crashed mid-way; it may be retaken.
const STALE_CLAIM_MS = 60_000;

export type ClaimResult =
  | { claimed: true; id: string }
  | { claimed: false; existing: ToolExecutionRow };

export const toolsRepository = {
  /**
   * Claims an idempotency key BEFORE the side effect runs. The insert either creates the
   * "pending" row (we own the key) or hits the unique constraint (someone already ran, or is
   * running, this exact call). The database decides, so two concurrent requests can't both win.
   * A failed or stale claim can be taken over so the action can be retried.
   */
  async claim(values: {
    orgId: string;
    conversationId: string;
    toolName: string;
    idempotencyKey: string;
    args: unknown;
  }): Promise<ClaimResult> {
    const [inserted] = await db
      .insert(toolExecutions)
      .values({ ...values, status: 'pending' })
      .onConflictDoNothing({ target: [toolExecutions.orgId, toolExecutions.idempotencyKey] })
      .returning({ id: toolExecutions.id });
    if (inserted) return { claimed: true, id: inserted.id };

    const keyMatches = and(
      eq(toolExecutions.orgId, values.orgId),
      eq(toolExecutions.idempotencyKey, values.idempotencyKey),
    );
    const [retaken] = await db
      .update(toolExecutions)
      .set({ status: 'pending', result: null })
      .where(
        and(
          keyMatches,
          or(
            eq(toolExecutions.status, 'failed'),
            and(
              eq(toolExecutions.status, 'pending'),
              lt(toolExecutions.updatedAt, new Date(Date.now() - STALE_CLAIM_MS)),
            ),
          ),
        ),
      )
      .returning({ id: toolExecutions.id });
    if (retaken) return { claimed: true, id: retaken.id };

    const [existing] = await db.select().from(toolExecutions).where(keyMatches);
    if (!existing) throw new Error('tool execution vanished while claiming its key');
    return { claimed: false, existing };
  },

  async complete(id: string, result: unknown): Promise<void> {
    await db
      .update(toolExecutions)
      .set({ status: 'succeeded', result })
      .where(eq(toolExecutions.id, id));
  },

  async fail(id: string, result: unknown): Promise<void> {
    await db.update(toolExecutions).set({ status: 'failed', result }).where(eq(toolExecutions.id, id));
  },
};
