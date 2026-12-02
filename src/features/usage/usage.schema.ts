import { z } from 'zod';

export const usageQuery = z
  .object({
    // ISO dates or date-times; default: the last 30 days.
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
  })
  .refine((q) => !q.from || !q.to || q.from <= q.to, { message: '"from" must be before "to"' });

export type UsageQuery = z.infer<typeof usageQuery>;
