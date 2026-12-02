import { z } from 'zod';

// Argument schemas for each tool. They do double duty: converted to JSON Schema they tell
// the LLM what to send, and at runtime they validate what it actually sent.
// The .describe() texts are read by the model.

export const searchKnowledgeBaseArgs = z.object({
  query: z
    .string()
    .trim()
    .min(2)
    .max(500)
    .describe('A focused search query in plain words, e.g. "refund window for opened items"'),
});

// No arguments on purpose: it always returns the customer this conversation belongs to.
export const getCustomerDetailsArgs = z.object({});

export const getOrderStatusArgs = z.object({
  orderNumber: z
    .string()
    .trim()
    .min(3)
    .max(40)
    .transform((value) => value.toUpperCase())
    .describe('The order number exactly as the customer gave it, e.g. "ORD-1001"'),
});

export const getTicketStatusArgs = z.object({
  ticketReference: z
    .string()
    .trim()
    .max(20)
    .optional()
    .describe('The ticket reference the customer gave, e.g. "TCK-1A2B3C4D". Omit it to list their recent tickets.'),
});

const priority = z.enum(['low', 'medium', 'high', 'urgent']);

export const createSupportTicketArgs = z.object({
  subject: z.string().trim().min(5).max(200).describe('Short summary of the problem'),
  description: z
    .string()
    .trim()
    .min(10)
    .max(2_000)
    .describe('All relevant details: what happened, order number, what the customer wants'),
  priority: priority.optional().describe('Defaults to medium'),
});

export const escalateToHumanArgs = z.object({
  reason: z
    .string()
    .trim()
    .min(5)
    .max(1_000)
    .describe('Why a human is needed, with a short summary of the conversation so far'),
  priority: priority.optional().describe('Defaults to high'),
});
