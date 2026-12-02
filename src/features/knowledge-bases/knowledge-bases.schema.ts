import { z } from 'zod';

const name = z.string().trim().min(1).max(100);
const description = z.string().trim().max(1_000);

export const knowledgeBaseParams = z.object({
  kbId: z.uuid(),
});

export const createKnowledgeBaseBody = z.object({
  name,
  description: description.optional(),
});

export const updateKnowledgeBaseBody = z
  .object({
    name: name.optional(),
    // null clears the description; undefined leaves it unchanged.
    description: description.nullable().optional(),
  })
  .refine((body) => body.name !== undefined || body.description !== undefined, {
    message: 'Provide at least one of: name, description',
  });

export type CreateKnowledgeBaseInput = z.infer<typeof createKnowledgeBaseBody>;
export type UpdateKnowledgeBaseInput = z.infer<typeof updateKnowledgeBaseBody>;
