import { Redis } from 'ioredis';
import { env } from '../../config/env.js';
import { logger } from '../logger/logger.js';

/**
 * General-purpose Redis client (caching, rate limiting).
 * BullMQ gets its own connections in shared/queue because it needs different
 * settings (blocking commands, maxRetriesPerRequest: null).
 */
export const redis = new Redis(env.REDIS_URL, {
  // Connect on first command so importing this module never opens a socket.
  lazyConnect: true,
  // Commands fail quickly when Redis is down instead of queueing forever.
  maxRetriesPerRequest: 2,
});

redis.on('error', (err) => logger.warn({ err }, 'redis connection error'));

export async function pingRedis(): Promise<void> {
  await redis.ping();
}

export async function closeRedis(): Promise<void> {
  // quit() on a client that never connected would try to connect first.
  if (redis.status === 'wait' || redis.status === 'end') {
    redis.disconnect();
    return;
  }
  await redis.quit();
}
