import type { Request, Response } from 'express';
import { requireTenant } from '../../shared/middleware/index.js';
import type { ListCustomersQuery } from './customers.schema.js';
import { customersService } from './customers.service.js';

export const customersController = {
  async list(req: Request, res: Response) {
    const { orgId } = requireTenant(req);
    const { email } = req.query as ListCustomersQuery;
    res.json({ items: await customersService.list(orgId, email) });
  },

  async get(req: Request, res: Response) {
    const { orgId } = requireTenant(req);
    const { customerId } = req.params as { customerId: string };
    res.json(await customersService.getWithOrders(orgId, customerId));
  },
};
