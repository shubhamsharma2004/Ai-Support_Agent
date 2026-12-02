import {
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAt, id, updatedAt } from './common.js';
import { orgIdColumn } from './organizations.js';

// Mock e-commerce data the agent's tools read (customer details, order status).
// In a real deployment this would come from the tenant's own shop system via an API.

export const customers = pgTable(
  'customers',
  {
    id: id(),
    orgId: orgIdColumn(),
    name: text('name').notNull(),
    email: text('email').notNull(),
    phone: text('phone'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [unique('customers_org_email_unique').on(t.orgId, t.email)],
);

export const orderStatus = pgEnum('order_status', [
  'pending',
  'processing',
  'shipped',
  'delivered',
  'cancelled',
  'refunded',
]);

export interface OrderItem {
  sku: string;
  name: string;
  quantity: number;
  unitPriceCents: number;
}

export const orders = pgTable(
  'orders',
  {
    id: id(),
    orgId: orgIdColumn(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    // Human-facing number customers quote in chat (e.g. "ORD-1001"); unique per org only.
    orderNumber: text('order_number').notNull(),
    status: orderStatus('status').notNull(),
    // Money as integer cents: floats can't represent amounts like 0.10 exactly.
    totalCents: integer('total_cents').notNull(),
    currency: text('currency').notNull().default('USD'),
    items: jsonb('items').$type<OrderItem[]>().notNull(),
    carrier: text('carrier'),
    trackingNumber: text('tracking_number'),
    estimatedDelivery: date('estimated_delivery', { mode: 'string' }),
    placedAt: timestamp('placed_at', { withTimezone: true }).notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('orders_org_number_unique').on(t.orgId, t.orderNumber),
    index('orders_customer_idx').on(t.customerId),
  ],
);
