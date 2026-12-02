import { z } from 'zod';
import { orderStatus } from '../../shared/db/schema.js';

export const customerParams = z.object({
  customerId: z.uuid(),
});

export const listCustomersQuery = z.object({
  email: z.email().optional(),
});

export const createCustomerBody = z.object({
  name: z.string().trim().min(1).max(100),
  // Stored lower-cased, so "Alex@Example.com" and "alex@example.com" are the same customer.
  email: z
    .email()
    .max(254)
    .transform((email) => email.toLowerCase()),
  phone: z.string().trim().max(30).optional(),
});

const orderItem = z.object({
  name: z.string().trim().min(1).max(200),
  sku: z.string().trim().max(50).optional(),
  quantity: z.number().int().min(1).max(1_000),
  // Money as integer minor units (cents, paise): no floating-point rounding.
  unitPriceCents: z.number().int().min(0).max(100_000_000),
});

export const createOrderBody = z.object({
  orderNumber: z
    .string()
    .trim()
    .min(3)
    .max(40)
    .transform((value) => value.toUpperCase()),
  status: z.enum(orderStatus.enumValues).default('processing'),
  items: z.array(orderItem).min(1).max(50),
  currency: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{3}$/, 'Use a 3-letter currency code such as USD or INR')
    .transform((value) => value.toUpperCase())
    .default('USD'),
  carrier: z.string().trim().max(50).optional(),
  trackingNumber: z.string().trim().max(60).optional(),
  estimatedDelivery: z.iso.date().optional(),
});

export type ListCustomersQuery = z.infer<typeof listCustomersQuery>;
export type CreateCustomerInput = z.infer<typeof createCustomerBody>;
export type CreateOrderInput = z.infer<typeof createOrderBody>;
