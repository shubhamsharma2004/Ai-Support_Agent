import { sql } from 'drizzle-orm';
import { boolean, integer, pgTable, text, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, id, updatedAt } from './common.js';

/** The tenant. Every other business table points back here through org_id. */
export const organizations = pgTable('organizations', {
  id: id(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  // Only a SHA-256 hash is stored, so a database leak does not leak usable API keys.
  apiKeyHash: text('api_key_hash').notNull().unique(),
  // First characters of the key, safe to show so admins can tell keys apart.
  apiKeyPrefix: text('api_key_prefix').notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** org_id column for tenant-owned tables. Deleting an organization removes all of its data. */
export const orgIdColumn = () =>
  uuid('org_id')
    .notNull()
    .references(() => organizations.id, { onDelete: 'cascade' });

/**
 * Per-organization system prompt, versioned: every change inserts a new row instead of
 * overwriting, so a bad prompt can be rolled back and each answer can be traced to the
 * prompt version that produced it.
 */
export const promptVersions = pgTable(
  'prompt_versions',
  {
    id: id(),
    orgId: orgIdColumn(),
    version: integer('version').notNull(),
    content: text('content').notNull(),
    isActive: boolean('is_active').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    unique('prompt_versions_org_version_unique').on(t.orgId, t.version),
    // Partial unique index: the database itself guarantees at most one active prompt per org.
    uniqueIndex('prompt_versions_one_active_per_org')
      .on(t.orgId)
      .where(sql`${t.isActive}`),
  ],
);
