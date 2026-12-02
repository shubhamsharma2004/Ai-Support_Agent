// Postgres error code for a violated UNIQUE constraint or unique index.
const UNIQUE_VIOLATION = '23505';

interface PgErrorLike {
  code: string;
  constraint?: string;
}

// Drizzle wraps driver errors (err.cause), so walk the cause chain to find the pg error.
function findPgError(err: unknown): PgErrorLike | undefined {
  let current: unknown = err;
  for (let depth = 0; depth < 5 && current; depth++) {
    if (typeof current === 'object' && typeof (current as PgErrorLike).code === 'string') {
      return current as PgErrorLike;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/**
 * True when an insert/update hit a unique constraint. Services rely on the database
 * for uniqueness (instead of "check, then insert") because only the database is safe
 * against two concurrent requests.
 */
export function isUniqueViolation(err: unknown, constraint?: string): boolean {
  const pgError = findPgError(err);
  if (pgError?.code !== UNIQUE_VIOLATION) return false;
  return constraint === undefined || pgError.constraint === constraint;
}
