import { z } from 'zod';

export const customerParams = z.object({
  customerId: z.uuid(),
});

export const listCustomersQuery = z.object({
  email: z.email().optional(),
});

export type ListCustomersQuery = z.infer<typeof listCustomersQuery>;
