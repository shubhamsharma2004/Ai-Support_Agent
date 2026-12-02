import { isUniqueViolation } from '../../shared/db/errors.js';
import { ConflictError, NotFoundError } from '../../shared/errors/index.js';
import type { CreateCustomerInput, CreateOrderInput } from './customers.schema.js';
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
  async create(orgId: string, input: CreateCustomerInput): Promise<CustomerDto> {
    try {
      const row = await repo.insertCustomer({
        orgId,
        name: input.name,
        email: input.email,
        phone: input.phone || null,
      });
      return toCustomerDto(row);
    } catch (err) {
      if (isUniqueViolation(err, 'customers_org_email_unique')) {
        throw new ConflictError(`A customer with email ${input.email} already exists`, { field: 'email' });
      }
      throw err;
    }
  },

  /** Adds an order to one of the org's customers; the total is computed from the items. */
  async addOrder(orgId: string, customerId: string, input: CreateOrderInput): Promise<OrderDto> {
    await this.get(orgId, customerId); // 404 unless the customer belongs to this org
    try {
      const row = await repo.insertOrder({
        orgId,
        customerId,
        orderNumber: input.orderNumber,
        status: input.status,
        items: input.items.map((item) => ({
          sku: item.sku ?? '',
          name: item.name,
          quantity: item.quantity,
          unitPriceCents: item.unitPriceCents,
        })),
        totalCents: input.items.reduce((sum, item) => sum + item.quantity * item.unitPriceCents, 0),
        currency: input.currency,
        carrier: input.carrier || null,
        trackingNumber: input.trackingNumber || null,
        estimatedDelivery: input.estimatedDelivery ?? null,
        placedAt: new Date(),
      });
      return toOrderDto(row);
    } catch (err) {
      if (isUniqueViolation(err, 'orders_org_number_unique')) {
        throw new ConflictError(`Order ${input.orderNumber} already exists`, { field: 'orderNumber' });
      }
      throw err;
    }
  },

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
