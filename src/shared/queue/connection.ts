import { Redis } from 'ioredis';
import { env } from '../../config/env.js';
import { logger } from '../logger/logger.js';

/**
 * BullMQ connections are separate from the cache client in shared/redis because they need
 * different settings. Workers use blocking Redis commands that wait for jobs, and BullMQ
 * requires maxRetriesPerRequest: null for them so a slow Redis doesn't make the worker
 * give up on its own connection.
 */
export function createQueueConnection(role: 'producer' | 'worker'): Redis {
  const connection = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: role === 'worker' ? null : 2,
  });
  connection.on('error', (err) => logger.warn({ err, role }, 'queue redis connection error'));
  return connection;
}
