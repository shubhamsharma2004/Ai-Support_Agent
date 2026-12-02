import { Router } from 'express';
import { validate } from '../../shared/middleware/index.js';
import { customersController as controller } from './customers.controller.js';
import {
  createCustomerBody,
  createOrderBody,
  customerParams,
  listCustomersQuery,
} from './customers.schema.js';

/**
 * Mounted under /api/v1/customers behind the tenant API key. Customers and orders are mock
 * data standing in for the tenant's shop system; they can be seeded or added here so the
 * agent's tools have something to look up.
 */
export const customersRouter = Router();

customersRouter.get('/', validate({ query: listCustomersQuery }), controller.list);
customersRouter.post('/', validate({ body: createCustomerBody }), controller.create);
customersRouter.get('/:customerId', validate({ params: customerParams }), controller.get);
customersRouter.post(
  '/:customerId/orders',
  validate({ params: customerParams, body: createOrderBody }),
  controller.addOrder,
);
