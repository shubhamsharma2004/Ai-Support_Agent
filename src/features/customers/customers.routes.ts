import { Router } from 'express';
import { validate } from '../../shared/middleware/index.js';
import { customersController as controller } from './customers.controller.js';
import { customerParams, listCustomersQuery } from './customers.schema.js';

/**
 * Mounted under /api/v1/customers behind the tenant API key. Read-only: customers and
 * orders are seeded mock data standing in for the tenant's shop system.
 */
export const customersRouter = Router();

customersRouter.get('/', validate({ query: listCustomersQuery }), controller.list);
customersRouter.get('/:customerId', validate({ params: customerParams }), controller.get);
