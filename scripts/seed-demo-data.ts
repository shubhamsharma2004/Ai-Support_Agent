import { inArray } from 'drizzle-orm';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { hashApiKey } from '../src/features/organizations/organizations.service.js';
import * as schema from '../src/shared/db/schema.js';
import type { OrderItem } from '../src/shared/db/schema.js';

const { customers, knowledgeBases, orders, organizations, promptVersions } = schema;

type AnyDb = PgDatabase<PgQueryResultHKT, typeof schema>;

interface DemoOrder {
  orderNumber: string;
  customerEmail: string;
  status: (typeof schema.orderStatus.enumValues)[number];
  items: OrderItem[];
  placedDaysAgo: number;
  carrier?: string;
  trackingNumber?: string;
  estimatedDeliveryInDays?: number;
}

interface DemoOrg {
  name: string;
  slug: string;
  /** Fixed, well-known keys so demos and the web console work out of the box. Local development only. */
  apiKey: string;
  systemPrompt: string;
  knowledgeBase: { name: string; description: string };
  customers: { name: string; email: string; phone?: string }[];
  orders: DemoOrder[];
}

// Both orgs have a customer with the same email and an order with the same number
// (ORD-1001), which makes tenant isolation easy to demonstrate.
export const DEMO_ORGS: DemoOrg[] = [
  {
    name: 'Acme Gadgets',
    slug: 'acme-gadgets',
    apiKey: 'sa_demo_acme_gadgets_local_dev_key',
    systemPrompt:
      'You are Gizmo, the support assistant for Acme Gadgets, an online consumer electronics store. Be friendly, concise and practical.',
    knowledgeBase: { name: 'Help Center', description: 'Refund, shipping and product FAQs' },
    customers: [
      { name: 'Alex Morgan', email: 'alex.morgan@example.com', phone: '+1-555-0101' },
      { name: 'Priya Shah', email: 'priya.shah@example.com', phone: '+1-555-0102' },
      { name: 'Jordan Lee', email: 'jordan.lee@example.com' },
    ],
    orders: [
      {
        orderNumber: 'ORD-1001',
        customerEmail: 'alex.morgan@example.com',
        status: 'delivered',
        items: [{ sku: 'EB-PRO', name: 'Wireless Earbuds Pro', quantity: 1, unitPriceCents: 12999 }],
        placedDaysAgo: 20,
        carrier: 'UPS',
        trackingNumber: '1Z999AA10123456784',
      },
      {
        orderNumber: 'ORD-1002',
        customerEmail: 'alex.morgan@example.com',
        status: 'shipped',
        items: [
          { sku: 'SW-S2', name: 'Smart Watch S2', quantity: 1, unitPriceCents: 24900 },
          { sku: 'CH-USB-C', name: 'USB-C Fast Charger', quantity: 1, unitPriceCents: 1999 },
        ],
        placedDaysAgo: 3,
        carrier: 'FedEx',
        trackingNumber: '612999AA10NEW',
        estimatedDeliveryInDays: 2,
      },
      {
        orderNumber: 'ORD-1003',
        customerEmail: 'priya.shah@example.com',
        status: 'processing',
        items: [{ sku: 'SPK-MINI', name: 'Bluetooth Mini Speaker', quantity: 2, unitPriceCents: 5999 }],
        placedDaysAgo: 1,
        estimatedDeliveryInDays: 5,
      },
      {
        orderNumber: 'ORD-1004',
        customerEmail: 'jordan.lee@example.com',
        status: 'cancelled',
        items: [{ sku: 'HUB-7', name: '7-in-1 USB-C Hub', quantity: 1, unitPriceCents: 3999 }],
        placedDaysAgo: 10,
      },
      {
        orderNumber: 'ORD-1005',
        customerEmail: 'priya.shah@example.com',
        status: 'refunded',
        items: [{ sku: 'CASE-X', name: 'Phone Case', quantity: 1, unitPriceCents: 1499 }],
        placedDaysAgo: 35,
        carrier: 'USPS',
        trackingNumber: '9400100000000000000000',
      },
    ],
  },
  {
    name: 'Evergreen Outfitters',
    slug: 'evergreen-outfitters',
    apiKey: 'sa_demo_evergreen_outfitters_local_dev_key',
    systemPrompt:
      'You are the support assistant for Evergreen Outfitters, an outdoor clothing and gear shop. Be warm and helpful.',
    knowledgeBase: { name: 'Help Center', description: 'Returns, sizing and shipping FAQs' },
    customers: [
      { name: 'Alex Morgan', email: 'alex.morgan@example.com', phone: '+1-555-0201' },
      { name: 'Sam Rivera', email: 'sam.rivera@example.com' },
    ],
    orders: [
      {
        orderNumber: 'ORD-1001',
        customerEmail: 'sam.rivera@example.com',
        status: 'shipped',
        items: [{ sku: 'JKT-TRAIL', name: 'Trail Rain Jacket', quantity: 1, unitPriceCents: 18900 }],
        placedDaysAgo: 4,
        carrier: 'DHL',
        trackingNumber: 'JD014600003828',
        estimatedDeliveryInDays: 3,
      },
      {
        orderNumber: 'ORD-2002',
        customerEmail: 'alex.morgan@example.com',
        status: 'pending',
        items: [{ sku: 'BOOT-HK', name: 'Hiking Boots', quantity: 1, unitPriceCents: 13950 }],
        placedDaysAgo: 0,
      },
    ],
  },
];

const DAY_MS = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS);
const isoDateInDays = (days: number) =>
  new Date(Date.now() + days * DAY_MS).toISOString().slice(0, 10);

export interface SeededOrg {
  name: string;
  slug: string;
  orgId: string;
  apiKey: string;
  knowledgeBaseId: string;
  customers: number;
  orders: number;
}

export interface SeedResult {
  orgs: SeededOrg[];
  /** Ids of the demo orgs that were replaced, so the caller can delete their old files. */
  removedOrgIds: string[];
}

/**
 * Resets the demo organizations and recreates them. Re-runnable: deleting the demo orgs
 * cascades to all of their data, and other orgs are never touched. Runs in one
 * transaction, so a failure leaves the previous demo data in place.
 */
export async function seedDemoData(db: AnyDb): Promise<SeedResult> {
  return db.transaction(async (tx) => {
    const removed = await tx
      .delete(organizations)
      .where(
        inArray(
          organizations.slug,
          DEMO_ORGS.map((org) => org.slug),
        ),
      )
      .returning({ id: organizations.id });

    const seeded: SeededOrg[] = [];
    for (const demo of DEMO_ORGS) {
      const [org] = await tx
        .insert(organizations)
        .values({
          name: demo.name,
          slug: demo.slug,
          apiKeyHash: hashApiKey(demo.apiKey),
          apiKeyPrefix: demo.apiKey.slice(0, 9),
        })
        .returning();
      if (!org) throw new Error(`failed to insert org ${demo.slug}`);

      await tx
        .insert(promptVersions)
        .values({ orgId: org.id, version: 1, content: demo.systemPrompt, isActive: true });

      const [kb] = await tx
        .insert(knowledgeBases)
        .values({ orgId: org.id, ...demo.knowledgeBase })
        .returning();
      if (!kb) throw new Error(`failed to insert knowledge base for ${demo.slug}`);

      const customerRows = await tx
        .insert(customers)
        .values(demo.customers.map((c) => ({ orgId: org.id, ...c })))
        .returning();
      const customerIdByEmail = new Map(customerRows.map((c) => [c.email, c.id]));

      await tx.insert(orders).values(
        demo.orders.map((order) => {
          const customerId = customerIdByEmail.get(order.customerEmail);
          if (!customerId) throw new Error(`unknown customer ${order.customerEmail}`);
          return {
            orgId: org.id,
            customerId,
            orderNumber: order.orderNumber,
            status: order.status,
            items: order.items,
            totalCents: order.items.reduce((sum, i) => sum + i.quantity * i.unitPriceCents, 0),
            carrier: order.carrier ?? null,
            trackingNumber: order.trackingNumber ?? null,
            estimatedDelivery:
              order.estimatedDeliveryInDays === undefined
                ? null
                : isoDateInDays(order.estimatedDeliveryInDays),
            placedAt: daysAgo(order.placedDaysAgo),
          };
        }),
      );

      seeded.push({
        name: org.name,
        slug: org.slug,
        orgId: org.id,
        apiKey: demo.apiKey,
        knowledgeBaseId: kb.id,
        customers: customerRows.length,
        orders: demo.orders.length,
      });
    }
    return { orgs: seeded, removedOrgIds: removed.map((row) => row.id) };
  });
}
