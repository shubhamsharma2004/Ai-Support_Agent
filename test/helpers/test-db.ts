import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';
import { sql } from 'drizzle-orm';
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import * as schema from '../../src/shared/db/schema.js';

const MIGRATIONS_FOLDER = fileURLToPath(
  new URL('../../src/shared/db/migrations', import.meta.url),
);

export type TestDb = PgliteDatabase<typeof schema>;

/**
 * In-memory Postgres (PGlite = real Postgres compiled to WebAssembly, with pgvector) with
 * the real migrations applied. Tests exercise the same SQL, constraints and indexes as
 * production, without Docker or a shared database.
 *
 * Returned in the shape of shared/db/client.ts so tests can swap it in with vi.mock.
 */
export async function createTestDb() {
  const client = new PGlite({ extensions: { vector } });
  const db = drizzle({ client, schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });

  return {
    db,
    pingDb: async () => {
      await client.query('select 1');
    },
    closeDb: () => client.close(),
  };
}

/** Wipes all data between tests. Every table references organizations, so CASCADE clears everything. */
export async function resetTestDb(db: TestDb): Promise<void> {
  await db.execute(sql`TRUNCATE organizations CASCADE`);
}
