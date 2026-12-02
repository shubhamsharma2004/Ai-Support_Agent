import { count, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { createTestDb } from '../../test/helpers/test-db.js';
import { customers, orders, organizations } from '../../src/shared/db/schema.js';
import { hashApiKey } from '../../src/features/organizations/organizations.service.js';
import { DEMO_ORGS, seedDemoData } from '../seed-demo-data.js';

const { db } = await createTestDb();

describe('seedDemoData', () => {
  it('creates the demo orgs with customers and orders', async () => {
    const { orgs, removedOrgIds } = await seedDemoData(db);

    expect(orgs.map((o) => o.slug)).toEqual(DEMO_ORGS.map((o) => o.slug));
    expect(removedOrgIds).toEqual([]);
    const [orderCount] = await db.select({ n: count() }).from(orders);
    expect(orderCount?.n).toBe(DEMO_ORGS.reduce((sum, o) => sum + o.orders.length, 0));

    // The stored hash matches the published demo key, so the key works against the API.
    const [acme] = await db
      .select()
      .from(organizations)
      .where(eq(organizations.slug, 'acme-gadgets'));
    expect(acme?.apiKeyHash).toBe(hashApiKey(DEMO_ORGS[0]!.apiKey));
  });

  it('is safe to run again: data is reset, not duplicated, and other orgs survive', async () => {
    await db
      .insert(organizations)
      .values({ name: 'Real Customer', slug: 'real-customer', apiKeyHash: 'h', apiKeyPrefix: 'sa_' });

    const first = await seedDemoData(db);
    const second = await seedDemoData(db);
    expect(second.removedOrgIds.sort()).toEqual(first.orgs.map((o) => o.orgId).sort());

    const [orgCount] = await db.select({ n: count() }).from(organizations);
    expect(orgCount?.n).toBe(DEMO_ORGS.length + 1);
    const [customerCount] = await db.select({ n: count() }).from(customers);
    expect(customerCount?.n).toBe(DEMO_ORGS.reduce((sum, o) => sum + o.customers.length, 0));
  });
});
