import type { Request, Response } from 'express';
import { requireTenant } from '../../shared/middleware/index.js';
import type {
  CreateCustomerInput,
  CreateOrderInput,
  ListCustomersQuery,
} from './customers.schema.js';
import { customersService } from './customers.service.js';

type Params = { customerId: string };

export const customersController = {
  async list(req: Request, res: Response) {
    const { orgId } = requireTenant(req);
    const { email } = req.query as ListCustomersQuery;
    res.json({ items: await customersService.list(orgId, email) });
  },

  async get(req: Request, res: Response) {
    const { orgId } = requireTenant(req);
    const { customerId } = req.params as Params;
    res.json(await customersService.getWithOrders(orgId, customerId));
  },

  async create(req: Request, res: Response) {
    const { orgId } = requireTenant(req);
    res.status(201).json(await customersService.create(orgId, req.body as CreateCustomerInput));
  },

  async addOrder(req: Request, res: Response) {
    const { orgId } = requireTenant(req);
    const { customerId } = req.params as Params;
    res.status(201).json(await customersService.addOrder(orgId, customerId, req.body as CreateOrderInput));
  },
};
