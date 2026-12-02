import { z } from 'zod';

export const searchBody = z.object({
  query: z.string().trim().min(1).max(1_000),
  knowledgeBaseIds: z.array(z.uuid()).min(1).max(20).optional(),
  topK: z.number().int().min(1).max(20).optional(),
  minScore: z.number().min(0).max(1).optional(),
});

export type SearchInput = z.infer<typeof searchBody>;
