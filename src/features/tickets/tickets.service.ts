import { NotFoundError } from '../../shared/errors/index.js';
import type { ListTicketsQuery } from './tickets.schema.js';
import { ticketsRepository as repo } from './tickets.repository.js';
import type { NewTicketInput, TicketDto, TicketRow, TicketStatus } from './tickets.types.js';

function toDto(row: TicketRow): TicketDto {
  return {
    id: row.id,
    kind: row.kind,
    subject: row.subject,
    description: row.description,
    priority: row.priority,
    status: row.status,
    conversationId: row.conversationId,
    customerId: row.customerId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

const notFound = () => new NotFoundError('Ticket not found');

export const ticketsService = {
  async createSupportTicket(orgId: string, input: NewTicketInput): Promise<TicketDto> {
    const row = await repo.insert({
      orgId,
      kind: 'support',
      conversationId: input.conversationId,
      customerId: input.customerId,
      subject: input.subject,
      description: input.description,
      priority: input.priority ?? 'medium',
    });
    return toDto(row);
  },

  /**
   * Hands the conversation to a human. A conversation needs at most one open escalation:
   * if the customer asks for a human three times, the team should see one request, not three.
   */
  async escalate(
    orgId: string,
    input: NewTicketInput & { conversationId: string },
  ): Promise<{ ticket: TicketDto; alreadyEscalated: boolean }> {
    const existing = await repo.findOpenEscalation(orgId, input.conversationId);
    if (existing) return { ticket: toDto(existing), alreadyEscalated: true };

    const row = await repo.insert({
      orgId,
      kind: 'escalation',
      conversationId: input.conversationId,
      customerId: input.customerId,
      subject: input.subject,
      description: input.description,
      priority: input.priority ?? 'high',
    });
    return { ticket: toDto(row), alreadyEscalated: false };
  },

  /**
   * Tickets of one customer, for the agent's get_ticket_status tool. Always scoped to the
   * customer, so a reference belonging to someone else is simply not found.
   */
  async listForCustomer(
    orgId: string,
    customerId: string,
    idPrefix?: string,
  ): Promise<TicketDto[]> {
    const rows = await repo.listForCustomer(orgId, customerId, {
      ...(idPrefix ? { idPrefix } : {}),
      limit: idPrefix ? 1 : 5,
    });
    return rows.map(toDto);
  },

  async list(orgId: string, filters: ListTicketsQuery): Promise<TicketDto[]> {
    const rows = await repo.list(orgId, filters);
    return rows.map(toDto);
  },

  async get(orgId: string, ticketId: string): Promise<TicketDto> {
    const row = await repo.findById(orgId, ticketId);
    if (!row) throw notFound();
    return toDto(row);
  },

  async delete(orgId: string, ticketId: string): Promise<void> {
    const deleted = await repo.delete(orgId, ticketId);
    if (!deleted) throw notFound();
  },

  async updateStatus(orgId: string, ticketId: string, status: TicketStatus): Promise<TicketDto> {
    const row = await repo.updateStatus(orgId, ticketId, status);
    if (!row) throw notFound();
    return toDto(row);
  },
};
