import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../../shared/db/client.js';
import { tickets } from '../../shared/db/schema.js';
import type { ListTicketsQuery } from './tickets.schema.js';
import type { TicketRow, TicketStatus } from './tickets.types.js';

const OPEN_STATUSES: TicketStatus[] = ['open', 'in_progress'];

export const ticketsRepository = {
  async insert(values: typeof tickets.$inferInsert): Promise<TicketRow> {
    const [row] = await db.insert(tickets).values(values).returning();
    if (!row) throw new Error('insert into tickets returned no row');
    return row;
  },

  async list(orgId: string, filters: ListTicketsQuery): Promise<TicketRow[]> {
    return db
      .select()
      .from(tickets)
      .where(
        and(
          eq(tickets.orgId, orgId),
          filters.status ? eq(tickets.status, filters.status) : undefined,
          filters.kind ? eq(tickets.kind, filters.kind) : undefined,
          filters.conversationId ? eq(tickets.conversationId, filters.conversationId) : undefined,
        ),
      )
      .orderBy(desc(tickets.createdAt));
  },

  async findById(orgId: string, ticketId: string): Promise<TicketRow | undefined> {
    const [row] = await db
      .select()
      .from(tickets)
      .where(and(eq(tickets.orgId, orgId), eq(tickets.id, ticketId)));
    return row;
  },

  async findOpenEscalation(orgId: string, conversationId: string): Promise<TicketRow | undefined> {
    const [row] = await db
      .select()
      .from(tickets)
      .where(
        and(
          eq(tickets.orgId, orgId),
          eq(tickets.conversationId, conversationId),
          eq(tickets.kind, 'escalation'),
          inArray(tickets.status, OPEN_STATUSES),
        ),
      )
      .limit(1);
    return row;
  },

  async updateStatus(
    orgId: string,
    ticketId: string,
    status: TicketStatus,
  ): Promise<TicketRow | undefined> {
    const [row] = await db
      .update(tickets)
      .set({ status })
      .where(and(eq(tickets.orgId, orgId), eq(tickets.id, ticketId)))
      .returning();
    return row;
  },
};
