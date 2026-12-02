import type { Request, Response } from 'express';
import { requireTenant } from '../../shared/middleware/index.js';
import type { UsageQuery } from './usage.schema.js';
import { usageService } from './usage.service.js';

export const usageController = {
  async report(req: Request, res: Response) {
    const { orgId } = requireTenant(req);
    res.json(await usageService.report(orgId, req.query as UsageQuery));
  },
};
