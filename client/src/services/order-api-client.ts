import { request } from './api-client';
import type { ComputedPosition } from '../types/investment';
import type {
  AddOrderFormData,
  UpdateOrderFormData,
  OrderListItem,
  OrderWithTicker,
} from '../types/order';

export type { ComputedPosition };

/**
 * Converts a Date object to "YYYY-MM-DD" using the local timezone.
 * Avoids the UTC off-by-one that occurs with toISOString() when the local
 * timezone is behind UTC (e.g. BRT = UTC-3).
 */
function toLocalDateString(date: Date): string {
  return date.toLocaleDateString('en-CA'); // en-CA formats as YYYY-MM-DD
}

/**
 * Fetches all orders for a given investment, sorted by orderDate DESC
 * with createdAt DESC as a tiebreaker.
 * GET /api/investments/:id/orders
 */
export function fetchOrders(investmentId: string): Promise<OrderListItem[]> {
  return request<OrderListItem[]>(`/api/investments/${encodeURIComponent(investmentId)}/orders`);
}

/**
 * Fetches all orders across all investments, latest first.
 * Each order is enriched with its ticker symbol.
 * GET /api/orders
 */
export function fetchAllOrders(): Promise<OrderWithTicker[]> {
  return request<OrderWithTicker[]>('/api/orders');
}

/**
 * Creates a new order for a given investment and returns the updated computed position.
 * POST /api/investments/:id/orders
 */
export function createOrder(
  investmentId: string,
  data: AddOrderFormData,
): Promise<ComputedPosition> {
  const body = {
    type: data.type,
    quantity: data.quantity,
    price: data.price,
    orderDate: toLocalDateString(data.orderDate),
    ...(data.contractedRate !== undefined && { contractedRate: data.contractedRate }),
    ...(data.code !== undefined && { code: data.code }),
    ...(data.maturityDate !== undefined && {
      maturityDate: data.maturityDate ? toLocalDateString(data.maturityDate) : null,
    }),
  };

  return request<ComputedPosition>(
    `/api/investments/${encodeURIComponent(investmentId)}/orders`,
    {
      method: 'POST',
      body: JSON.stringify(body),
    },
  );
}

/**
 * Deletes an existing order and returns the updated computed position.
 * DELETE /api/investments/:id/orders/:orderId
 */
export function deleteOrder(
  investmentId: string,
  orderId: string,
): Promise<ComputedPosition> {
  return request<ComputedPosition>(
    `/api/investments/${encodeURIComponent(investmentId)}/orders/${encodeURIComponent(orderId)}`,
    { method: 'DELETE' },
  );
}

/**
 * Updates an existing order and returns the updated computed position.
 * Only the provided fields are changed (partial update).
 * PUT /api/investments/:id/orders/:orderId
 */
export function updateOrder(
  investmentId: string,
  orderId: string,
  data: UpdateOrderFormData,
): Promise<ComputedPosition> {
  const body: Record<string, unknown> = {
    ...(data.type !== undefined && { type: data.type }),
    ...(data.quantity !== undefined && { quantity: data.quantity }),
    ...(data.price !== undefined && { price: data.price }),
    ...(data.orderDate !== undefined && {
      orderDate: toLocalDateString(data.orderDate),
    }),
    ...(data.contractedRate !== undefined && { contractedRate: data.contractedRate }),
    ...(data.code !== undefined && { code: data.code }),
    ...(data.maturityDate !== undefined && {
      maturityDate: data.maturityDate ? toLocalDateString(data.maturityDate) : null,
    }),
    ...(data.averagePriceAtSell !== undefined && { averagePriceAtSell: data.averagePriceAtSell }),
  };

  return request<ComputedPosition>(
    `/api/investments/${encodeURIComponent(investmentId)}/orders/${encodeURIComponent(orderId)}`,
    {
      method: 'PUT',
      body: JSON.stringify(body),
    },
  );
}
