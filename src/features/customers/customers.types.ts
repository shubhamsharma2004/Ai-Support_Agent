import type { customers, OrderItem, orders } from '../../shared/db/schema.js';

export type CustomerRow = typeof customers.$inferSelect;
export type OrderRow = typeof orders.$inferSelect;

export interface CustomerDto {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  createdAt: Date;
}

export interface OrderDto {
  id: string;
  orderNumber: string;
  status: OrderRow['status'];
  items: OrderItem[];
  totalCents: number;
  currency: string;
  carrier: string | null;
  trackingNumber: string | null;
  estimatedDelivery: string | null;
  placedAt: Date;
}

export interface CustomerWithOrdersDto extends CustomerDto {
  orders: OrderDto[];
}
