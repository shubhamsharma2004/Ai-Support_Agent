import type { Request, RequestHandler } from 'express';
import type { Redis } from 'ioredis';
import { RateLimitError } from '../errors/index.js';
import { logger } from '../logger/logger.js';

export interface RateLimitStore {
  /** Counts one request for `key` and reports the count in the current window. */
  hit(key: string, windowSeconds: number): Promise<{ count: number; resetSeconds: number }>;
}

/**
 * Fixed-window counter in Redis: INCR the key, and set its expiry only when the window
 * starts (EXPIRE ... NX). Redis is shared by every API instance, so the limit holds
 * across the whole cluster, unlike an in-memory counter per process.
 */
export function redisRateLimitStore(redis: Redis): RateLimitStore {
  return {
    async hit(key, windowSeconds) {
      const results = await redis
        .multi()
        .incr(key)
        .expire(key, windowSeconds, 'NX')
        .ttl(key)
        .exec();
      if (!results) throw new Error('rate limit transaction was aborted');
      const [[incrErr, count], , [ttlErr, ttl]] = results as [
        [Error | null, number],
        unknown,
        [Error | null, number],
      ];
      if (incrErr || ttlErr) throw incrErr ?? ttlErr;
      return { count, resetSeconds: ttl > 0 ? ttl : windowSeconds };
    },
  };
}

export interface RateLimitOptions {
  store: RateLimitStore;
  name: string;
  limit: number;
  windowSeconds: number;
  /** What is being limited, e.g. the org id or the conversation id. */
  key: (req: Request) => string;
}

/**
 * Rejects requests over the limit with 429 and standard RateLimit-* / Retry-After headers.
 *
 * Fails open: if Redis is down, requests are allowed and a warning is logged. For a support
 * chat, briefly losing rate limiting is better than refusing every customer.
 */
export function rateLimit(options: RateLimitOptions): RequestHandler {
  return async (req, res, next) => {
    let result: { count: number; resetSeconds: number };
    try {
      result = await options.store.hit(
        `rl:${options.name}:${options.key(req)}`,
        options.windowSeconds,
      );
    } catch (err) {
      logger.warn({ err, limiter: options.name }, 'rate limiter unavailable, allowing request');
      next();
      return;
    }

    const remaining = Math.max(0, options.limit - result.count);
    res.setHeader('RateLimit-Limit', options.limit);
    res.setHeader('RateLimit-Remaining', remaining);
    res.setHeader('RateLimit-Reset', result.resetSeconds);

    if (result.count > options.limit) {
      res.setHeader('Retry-After', result.resetSeconds);
      throw new RateLimitError(
        `Too many messages, please wait ${result.resetSeconds} seconds and try again`,
      );
    }
    next();
  };
}
