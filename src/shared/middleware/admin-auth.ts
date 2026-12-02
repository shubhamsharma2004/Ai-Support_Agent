import type { RequestHandler } from 'express';
import { env } from '../../config/env.js';
import { UnauthorizedError } from '../errors/index.js';
import { safeEqual } from '../utils/crypto.js';

export const ADMIN_KEY_HEADER = 'x-admin-key';

/**
 * Guards platform-operator routes (creating/listing tenants). Tenants never get this key;
 * they authenticate with their own org API key instead.
 */
export const requireAdmin: RequestHandler = (req, _res, next) => {
  const provided = req.get(ADMIN_KEY_HEADER);
  // Constant-time comparison so response timing doesn't reveal how much of the key matched.
  if (!provided || !safeEqual(provided, env.ADMIN_API_KEY)) {
    throw new UnauthorizedError('Invalid or missing admin key');
  }
  next();
};
