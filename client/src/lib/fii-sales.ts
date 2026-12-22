import type { OrderWithTicker } from '@/types/order';
import { calculateSellProfit, calculateSellTotalInvested } from '@/lib/investment-calculator';

export function isFiiSector(sector: string | null): boolean {
  return sector === 'FIIs' || sector?.startsWith('FIIs — ') === true;
}

export interface OrderSellMetrics {
  quantity: number;
  sellPrice: number;
  averagePriceAtSell: number | null;
  totalSold: number;
  totalInvested: number | null;
  profit: number | null;
}

export interface FiiSalesSummary {
  sales: OrderWithTicker[];
  missingAveragePriceCount: number;
  totalSold: number;
  totalInvested: number;
  realizedProfit: number | null;
}

export function computeOrderSellMetrics(order: OrderWithTicker): OrderSellMetrics {
  const quantity = parseFloat(order.quantity);
  const sellPrice = parseFloat(order.price);
  const averagePriceAtSell =
    order.averagePriceAtSell === null ? null : parseFloat(order.averagePriceAtSell);
  const totalSold = quantity * sellPrice;
  const totalInvested = calculateSellTotalInvested(quantity, averagePriceAtSell);
  const profit = calculateSellProfit(totalSold, totalInvested);

  return {
    quantity,
    sellPrice,
    averagePriceAtSell,
    totalSold,
    totalInvested,
    profit,
  };
}

/**
 * Computes aggregate proceeds, cost basis, and realized profit for FII SELL orders.
 * Returns `realizedProfit: null` when any matching FII sale is missing `averagePriceAtSell`.
 */
export function summarizeFiiSales(orders: readonly OrderWithTicker[]): FiiSalesSummary {
  const sales = orders.filter((order) => order.type === 'SELL' && isFiiSector(order.sector));
  const withAveragePrice = sales.filter((order) => order.averagePriceAtSell !== null);
  const missingAveragePriceCount = sales.length - withAveragePrice.length;
  const totalSold = sales.reduce(
    (total, order) => total + parseFloat(order.quantity) * parseFloat(order.price),
    0,
  );
  const totalInvested = withAveragePrice.reduce(
    (total, order) =>
      total + parseFloat(order.quantity) * parseFloat(order.averagePriceAtSell ?? '0'),
    0,
  );
  const realizedProfit = missingAveragePriceCount === 0 ? totalSold - totalInvested : null;

  return {
    sales,
    missingAveragePriceCount,
    totalSold,
    totalInvested,
    realizedProfit,
  };
}
