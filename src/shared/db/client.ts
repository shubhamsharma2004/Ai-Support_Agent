import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { env } from '../../config/env.js';
import { logger } from '../logger/logger.js';
import * as schema from './schema.js';

// One pool per process. pg does not open a connection until the first query,
// so importing this module is cheap (and safe in unit tests).
export const pool = new pg.Pool({
  connectionString: env.DATABASE_URL,
  max: 10,
  // Fail fast instead of hanging requests when Postgres is down.
  connectionTimeoutMillis: 5_000,
  idleTimeoutMillis: 30_000,
});

// An idle client can error (e.g. Postgres restarts). Without this listener
// the error would be unhandled and crash the process.
pool.on('error', (err) => logger.error({ err }, 'idle postgres client error'));

export const db = drizzle({ client: pool, schema });
export type Db = typeof db;
export type DbTransaction = Parameters<Parameters<Db['transaction']>[0]>[0];
/** Repositories accept either, so a service can run several of them in one transaction. */
export type DbExecutor = Db | DbTransaction;

export async function pingDb(): Promise<void> {
  await pool.query('select 1');
}

export async function closeDb(): Promise<void> {
  await pool.end();
}
