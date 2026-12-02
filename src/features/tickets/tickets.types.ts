import type { tickets } from '../../shared/db/schema.js';

export type TicketRow = typeof tickets.$inferSelect;
export type TicketKind = TicketRow['kind'];
export type TicketStatus = TicketRow['status'];
export type TicketPriority = TicketRow['priority'];

export interface TicketDto {
  id: string;
  kind: TicketKind;
  subject: string;
  description: string;
  priority: TicketPriority;
  status: TicketStatus;
  conversationId: string | null;
  customerId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface NewTicketInput {
  conversationId: string | null;
  customerId: string | null;
  subject: string;
  description: string;
  priority?: TicketPriority | undefined;
}
