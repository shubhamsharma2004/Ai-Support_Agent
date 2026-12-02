import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { logger } from '../logger/logger.js';
import { closeDb, db } from './client.js';

// Applies pending migrations using only runtime dependencies (drizzle-kit is a dev tool and
// isn't installed in the production image). Safe to run on every start: migrations already
// applied are recorded in the database and skipped.
// The build copies the SQL files next to this file (dist/shared/db/migrations).

const MIGRATIONS_FOLDER = fileURLToPath(new URL('./migrations', import.meta.url));

try {
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  logger.info('database migrations are up to date');
} catch (err) {
  logger.fatal({ err }, 'database migration failed');
  process.exitCode = 1;
} finally {
  await closeDb();
}
