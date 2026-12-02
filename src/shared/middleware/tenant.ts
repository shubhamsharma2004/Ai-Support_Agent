import type { Request, RequestHandler } from 'express';
import { UnauthorizedError } from '../errors/index.js';

export const API_KEY_HEADER = 'x-api-key';

/** The organization a request acts on behalf of. Set only by resolveTenant. */
export interface TenantContext {
  orgId: string;
  orgSlug: string;
}

// Adds req.tenant to Express's Request type.
declare global {
  namespace Express {
    interface Request {
      tenant?: TenantContext;
    }
  }
}

export type TenantLookup = (apiKey: string) => Promise<TenantContext | null>;

/**
 * Resolves the tenant from the organization's API key. The key both authenticates the
 * caller and identifies the org, unlike a bare x-org-id header, which anyone could forge.
 * The lookup is injected (wired in app.ts) so shared/ never imports a feature.
 */
export function resolveTenant(lookup: TenantLookup): RequestHandler {
  return async (req, _res, next) => {
    const apiKey = req.get(API_KEY_HEADER);
    if (!apiKey) throw new UnauthorizedError(`Missing ${API_KEY_HEADER} header`);

    const tenant = await lookup(apiKey);
    if (!tenant) throw new UnauthorizedError('Invalid API key');

    req.tenant = tenant;
    // Every later log line for this request carries the org id.
    req.log = req.log.child({ orgId: tenant.orgId });
    next();
  };
}

/**
 * Controllers call this instead of reading req.tenant directly. A missing tenant means
 * a route was mounted without resolveTenant: a bug, so it surfaces as a 500, not a 401.
 */
export function requireTenant(req: Request): TenantContext {
  if (!req.tenant) throw new Error('Tenant middleware is not mounted on this route');
  return req.tenant;
}
