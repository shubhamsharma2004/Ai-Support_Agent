import { z } from 'zod';

export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const systemPrompt = z.string().trim().min(1).max(8_000);

export const createOrganizationBody = z.object({
  name: z.string().trim().min(2).max(100),
  // Optional: derived from the name when omitted.
  slug: z
    .string()
    .trim()
    .min(2)
    .max(50)
    .regex(SLUG_PATTERN, 'Use lowercase letters, numbers and single dashes')
    .optional(),
  systemPrompt: systemPrompt.optional(),
});

export const updateSystemPromptBody = z.object({
  content: systemPrompt,
});

export const promptVersionParams = z.object({
  version: z.coerce.number().int().positive(),
});

export type CreateOrganizationInput = z.infer<typeof createOrganizationBody>;
export type UpdateSystemPromptInput = z.infer<typeof updateSystemPromptBody>;
