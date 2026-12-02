import { timestamp, uuid } from 'drizzle-orm/pg-core';

// Column helpers shared by every table, so ids and timestamps look the same everywhere.

/** Random UUIDs (not serial ints) so ids can't be guessed or enumerated across tenants. */
export const id = () => uuid('id').primaryKey().defaultRandom();

export const createdAt = () =>
  timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

export const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());
