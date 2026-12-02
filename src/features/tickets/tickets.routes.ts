import { Router } from 'express';
import { validate } from '../../shared/middleware/index.js';
import { ticketsController as controller } from './tickets.controller.js';
import { listTicketsQuery, ticketParams, updateTicketBody } from './tickets.schema.js';

/** Mounted under /api/v1/tickets behind the tenant API key: the human team's view of tickets. */
export const ticketsRouter = Router();

ticketsRouter.get('/', validate({ query: listTicketsQuery }), controller.list);
ticketsRouter.get('/:ticketId', validate({ params: ticketParams }), controller.get);
ticketsRouter.delete('/:ticketId', validate({ params: ticketParams }), controller.delete);
ticketsRouter.patch(
  '/:ticketId',
  validate({ params: ticketParams, body: updateTicketBody }),
  controller.update,
);
