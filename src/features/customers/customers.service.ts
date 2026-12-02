import { NotFoundError } from '../../shared/errors/index.js';
import { customersRepository as repo } from './customers.repository.js';
import type {
  CustomerDto,
  CustomerRow,
  CustomerWithOrdersDto,
  OrderDto,
  OrderRow,
} from './customers.types.js';

function toCustomerDto(row: CustomerRow): CustomerDto {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone,
    createdAt: row.createdAt,
  };
}

function toOrderDto(row: OrderRow): OrderDto {
  return {
    id: row.id,
    orderNumber: row.orderNumber,
    status: row.status,
    items: row.items,
    totalCents: row.totalCents,
    currency: row.currency,
    carrier: row.carrier,
    trackingNumber: row.trackingNumber,
    estimatedDelivery: row.estimatedDelivery,
    placedAt: row.placedAt,
  };
}

const customerNotFound = () => new NotFoundError('Customer not found');

export const customersService = {
  async list(orgId: string, email?: string): Promise<CustomerDto[]> {
    const rows = await repo.list(orgId, email);
    return rows.map(toCustomerDto);
  },

  async get(orgId: string, customerId: string): Promise<CustomerDto> {
    const row = await repo.findById(orgId, customerId);
    if (!row) throw customerNotFound();
    return toCustomerDto(row);
  },

  async getWithOrders(orgId: string, customerId: string): Promise<CustomerWithOrdersDto> {
    const customer = await this.get(orgId, customerId);
    const orders = await repo.listOrders(orgId, customerId);
    return { ...customer, orders: orders.map(toOrderDto) };
  },

  /**
   * Order lookup for the agent's get_order_status tool. Another customer's order gives the
   * same "not found" as a non-existent one, so order numbers can't be probed.
   */
  async getOrder(orgId: string, customerId: string, orderNumber: string): Promise<OrderDto> {
    const row = await repo.findOrder(orgId, customerId, orderNumber);
    if (!row) throw new NotFoundError(`No order ${orderNumber} was found for this customer`);
    return toOrderDto(row);
  },
};
