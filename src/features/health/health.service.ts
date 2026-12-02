import { pingDb } from '../../shared/db/client.js';
import { logger } from '../../shared/logger/logger.js';
import { pingRedis } from '../../shared/redis/redis.js';
import { withTimeout } from '../../shared/utils/with-timeout.js';
import type { DependencyCheck, ReadinessReport } from './health.types.js';

const CHECK_TIMEOUT_MS = 2_000;

async function runCheck(name: string, check: () => Promise<void>): Promise<DependencyCheck> {
  const startedAt = performance.now();
  try {
    await withTimeout(check(), CHECK_TIMEOUT_MS, `${name} health check`);
    return { status: 'up', latencyMs: Math.round(performance.now() - startedAt) };
  } catch (err) {
    // The reason goes to logs only; the public endpoint just says "down".
    logger.warn({ err, dependency: name }, 'health check failed');
    return { status: 'down', latencyMs: Math.round(performance.now() - startedAt) };
  }
}

export const healthService = {
  /** Readiness = "can this instance serve traffic right now?" (all hard dependencies reachable). */
  async readiness(): Promise<ReadinessReport> {
    const [database, redis] = await Promise.all([
      runCheck('database', pingDb),
      runCheck('redis', pingRedis),
    ]);
    const allUp = database.status === 'up' && redis.status === 'up';
    return { status: allUp ? 'ok' : 'unavailable', checks: { database, redis } };
  },
};
