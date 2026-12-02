import { z } from 'zod';

export const MAX_MESSAGE_LENGTH = 4_000;

export const conversationParams = z.object({
  conversationId: z.uuid(),
});

export const createConversationBody = z.object({
  customerId: z.uuid(),
  title: z.string().trim().min(1).max(200).optional(),
});

export const listConversationsQuery = z.object({
  customerId: z.uuid().optional(),
});

export const updateConversationBody = z.object({
  status: z.enum(['open', 'closed']),
});

export const sendMessageBody = z.object({
  // Bounded so one message can't blow up the context window (and the token bill).
  message: z.string().trim().min(1).max(MAX_MESSAGE_LENGTH),
  // Optional: restrict knowledge base search to these KBs (default: all of the org's).
  knowledgeBaseIds: z.array(z.uuid()).min(1).max(20).optional(),
});

export type CreateConversationInput = z.infer<typeof createConversationBody>;
export type UpdateConversationInput = z.infer<typeof updateConversationBody>;
export type SendMessageInput = z.infer<typeof sendMessageBody>;
