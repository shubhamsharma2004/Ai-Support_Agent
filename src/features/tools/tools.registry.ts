import type { z } from 'zod';
import { customersService } from '../customers/customers.service.js';
import { retrievalService } from '../retrieval/retrieval.service.js';
import { ticketsService } from '../tickets/tickets.service.js';
import { BadRequestError, NotFoundError } from '../../shared/errors/index.js';
import {
  formatMoney,
  parseTicketReference,
  ticketReference,
  wrapDocument,
} from './tools.formatting.js';
import {
  createSupportTicketArgs,
  escalateToHumanArgs,
  getCustomerDetailsArgs,
  getOrderStatusArgs,
  getTicketStatusArgs,
  searchKnowledgeBaseArgs,
} from './tools.schema.js';
import type { ToolDefinition } from './tools.types.js';

/** Keeps each tool's handler typed by its own schema while the registry holds them all. */
function defineTool<S extends z.ZodObject>(tool: ToolDefinition<S>): ToolDefinition {
  return tool as unknown as ToolDefinition;
}

// The LLM picks among these by name and description (function calling). There is no
// if/else routing in our code: adding a tool means adding an entry here.

const searchKnowledgeBase = defineTool({
  name: 'search_knowledge_base',
  description:
    "Search the company's help documents (policies, shipping, returns, warranty, FAQ). Use it before answering any question about how things work. Returns the most relevant passages with their document names, or found=false when nothing relevant exists.",
  schema: searchKnowledgeBaseArgs,
  idempotent: false,
  async handler({ query }, ctx) {
    const result = await retrievalService.search(ctx.orgId, query, {
      knowledgeBaseIds: ctx.knowledgeBaseIds,
    });
    if (!result.found) {
      return {
        data: {
          found: false,
          message:
            'No relevant information was found in the knowledge base. Do not guess: tell the customer you do not have this information.',
        },
      };
    }
    return {
      data: {
        found: true,
        results: result.chunks.map((chunk, i) => ({
          source: i + 1,
          document: chunk.documentName,
          text: wrapDocument(i + 1, chunk.documentName, chunk.content),
        })),
      },
      citations: result.chunks.map((chunk) => ({
        documentId: chunk.documentId,
        documentName: chunk.documentName,
        chunkId: chunk.chunkId,
        score: Number(chunk.score.toFixed(4)),
      })),
    };
  },
});

const getCustomerDetails = defineTool({
  name: 'get_customer_details',
  description:
    'Get the profile and order list of the customer you are chatting with. Takes no arguments: it always returns the current customer.',
  schema: getCustomerDetailsArgs,
  idempotent: false,
  async handler(_args, ctx) {
    const customer = await customersService.getWithOrders(ctx.orgId, ctx.customerId);
    return {
      data: {
        name: customer.name,
        email: customer.email,
        phone: customer.phone,
        orders: customer.orders.map((order) => ({
          orderNumber: order.orderNumber,
          status: order.status,
          placedAt: order.placedAt.toISOString().slice(0, 10),
        })),
      },
    };
  },
});

const getOrderStatus = defineTool({
  name: 'get_order_status',
  description:
    "Get the status, items, total, carrier, tracking number and estimated delivery of one of the current customer's orders. Requires the order number; if the customer has not given it, ask for it (or use get_customer_details to list their orders).",
  schema: getOrderStatusArgs,
  idempotent: false,
  async handler({ orderNumber }, ctx) {
    const order = await customersService.getOrder(ctx.orgId, ctx.customerId, orderNumber);
    return {
      data: {
        orderNumber: order.orderNumber,
        status: order.status,
        placedAt: order.placedAt.toISOString().slice(0, 10),
        items: order.items.map((item) => ({
          name: item.name,
          quantity: item.quantity,
          price: formatMoney(item.unitPriceCents, order.currency),
        })),
        total: formatMoney(order.totalCents, order.currency),
        carrier: order.carrier,
        trackingNumber: order.trackingNumber,
        estimatedDelivery: order.estimatedDelivery,
      },
    };
  },
});

const createSupportTicket = defineTool({
  name: 'create_support_ticket',
  description:
    'Create a support ticket for an issue the team must follow up on (refund or return request, damaged or defective item, warranty claim, lost package). Collect the needed details first. Returns a ticket reference to give to the customer.',
  schema: createSupportTicketArgs,
  idempotent: true,
  async handler(args, ctx) {
    const ticket = await ticketsService.createSupportTicket(ctx.orgId, {
      conversationId: ctx.conversationId,
      customerId: ctx.customerId,
      subject: args.subject,
      description: args.description,
      priority: args.priority,
    });
    return {
      data: {
        ticketReference: ticketReference(ticket.id),
        status: ticket.status,
        priority: ticket.priority,
      },
    };
  },
});

const getTicketStatus = defineTool({
  name: 'get_ticket_status',
  description:
    "Look up the current customer's support tickets and escalations: status (open, in_progress, resolved, closed), subject and dates. Pass the ticket reference if the customer gives one (e.g. TCK-1A2B3C4D); without it, returns their most recent tickets. Only this customer's tickets can be found.",
  schema: getTicketStatusArgs,
  idempotent: false,
  async handler({ ticketReference: reference }, ctx) {
    let idPrefix: string | undefined;
    if (reference) {
      const parsed = parseTicketReference(reference);
      if (!parsed) {
        throw new BadRequestError('Ticket references look like TCK-1A2B3C4D (TCK- followed by 8 characters).');
      }
      idPrefix = parsed;
    }
    const found = await ticketsService.listForCustomer(ctx.orgId, ctx.customerId, idPrefix);
    if (reference && found.length === 0) {
      throw new NotFoundError(`No ticket ${reference.toUpperCase()} was found for this customer`);
    }
    return {
      data: {
        tickets: found.map((ticket) => ({
          ticketReference: ticketReference(ticket.id),
          kind: ticket.kind === 'escalation' ? 'escalation to a human agent' : 'support ticket',
          subject: ticket.subject,
          status: ticket.status,
          priority: ticket.priority,
          createdAt: ticket.createdAt.toISOString().slice(0, 10),
          lastUpdated: ticket.updatedAt.toISOString().slice(0, 10),
        })),
      },
    };
  },
});

const escalateToHuman = defineTool({
  name: 'escalate_to_human',
  description:
    'Hand the conversation to a human support agent. Use it when the customer asks for a human, is clearly frustrated or upset, or when you cannot resolve the issue.',
  schema: escalateToHumanArgs,
  idempotent: true,
  async handler(args, ctx) {
    const { ticket, alreadyEscalated } = await ticketsService.escalate(ctx.orgId, {
      conversationId: ctx.conversationId,
      customerId: ctx.customerId,
      subject: 'Customer needs a human agent',
      description: args.reason,
      priority: args.priority,
    });
    return {
      data: {
        ticketReference: ticketReference(ticket.id),
        alreadyEscalated,
        message: 'A human agent will review this conversation and follow up with the customer.',
      },
      escalated: true,
    };
  },
});

export const TOOLS: readonly ToolDefinition[] = [
  searchKnowledgeBase,
  getCustomerDetails,
  getOrderStatus,
  createSupportTicket,
  getTicketStatus,
  escalateToHuman,
];
