import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { db } from '../../shared/db/client.js';
import { customers, orders } from '../../shared/db/schema.js';
import type { CustomerRow, OrderRow } from './customers.types.js';

export const customersRepository = {
  async insertCustomer(values: typeof customers.$inferInsert): Promise<CustomerRow> {
    const [row] = await db.insert(customers).values(values).returning();
    if (!row) throw new Error('insert into customers returned no row');
    return row;
  },

  async insertOrder(values: typeof orders.$inferInsert): Promise<OrderRow> {
    const [row] = await db.insert(orders).values(values).returning();
    if (!row) throw new Error('insert into orders returned no row');
    return row;
  },

  async list(orgId: string, email?: string): Promise<CustomerRow[]> {
    return db
      .select()
      .from(customers)
      .where(
        and(
          eq(customers.orgId, orgId),
          email ? eq(sql`lower(${customers.email})`, email.toLowerCase()) : undefined,
        ),
      )
      .orderBy(asc(customers.name));
  },

  async findById(orgId: string, customerId: string): Promise<CustomerRow | undefined> {
    const [row] = await db
      .select()
      .from(customers)
      .where(and(eq(customers.orgId, orgId), eq(customers.id, customerId)));
    return row;
  },

  async listOrders(orgId: string, customerId: string): Promise<OrderRow[]> {
    return db
      .select()
      .from(orders)
      .where(and(eq(orders.orgId, orgId), eq(orders.customerId, customerId)))
      .orderBy(desc(orders.placedAt));
  },

  /** Scoped to org AND customer: a customer can only ever look up their own orders. */
  async findOrder(
    orgId: string,
    customerId: string,
    orderNumber: string,
  ): Promise<OrderRow | undefined> {
    const [row] = await db
      .select()
      .from(orders)
      .where(
        and(
          eq(orders.orgId, orgId),
          eq(orders.customerId, customerId),
          eq(orders.orderNumber, orderNumber),
        ),
      );
    return row;
  },
};
