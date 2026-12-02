import type { Request, Response } from 'express';
import { requireTenant } from '../../shared/middleware/index.js';
import type { ListTicketsQuery, UpdateTicketInput } from './tickets.schema.js';
import { ticketsService } from './tickets.service.js';

export const ticketsController = {
  async list(req: Request, res: Response) {
    const { orgId } = requireTenant(req);
    res.json({ items: await ticketsService.list(orgId, req.query as ListTicketsQuery) });
  },

  async get(req: Request, res: Response) {
    const { orgId } = requireTenant(req);
    const { ticketId } = req.params as { ticketId: string };
    res.json(await ticketsService.get(orgId, ticketId));
  },

  async delete(req: Request, res: Response) {
    const { orgId } = requireTenant(req);
    const { ticketId } = req.params as { ticketId: string };
    await ticketsService.delete(orgId, ticketId);
    res.status(204).end();
  },

  async update(req: Request, res: Response) {
    const { orgId } = requireTenant(req);
    const { ticketId } = req.params as { ticketId: string };
    const { status } = req.body as UpdateTicketInput;
    res.json(await ticketsService.updateStatus(orgId, ticketId, status));
  },
};
