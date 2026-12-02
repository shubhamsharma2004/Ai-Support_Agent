import { z } from 'zod';
import { ticketKind, ticketStatus } from '../../shared/db/schema.js';

export const ticketParams = z.object({
  ticketId: z.uuid(),
});

export const listTicketsQuery = z.object({
  status: z.enum(ticketStatus.enumValues).optional(),
  kind: z.enum(ticketKind.enumValues).optional(),
  conversationId: z.uuid().optional(),
});

export const updateTicketBody = z.object({
  status: z.enum(ticketStatus.enumValues),
});

export type ListTicketsQuery = z.infer<typeof listTicketsQuery>;
export type UpdateTicketInput = z.infer<typeof updateTicketBody>;
