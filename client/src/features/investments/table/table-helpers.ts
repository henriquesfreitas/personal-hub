import type { InvestmentListItem } from '@/types/investment';
import {
  calculatePortfolioWeight,
  calculateProfit,
  calculateTotalInvested,
  calculateTotalVariation,
} from '@/lib/investment-calculator';
import {
  getInvestmentCurrentTotal,
  getInvestmentDisplayName,
  getInvestmentUnitPrice,
  isManualPriceAsset,
  isPrincipalBasedFixedIncome,
} from '@/lib/investment-helpers';
import { formatQuantity } from '@/lib/utils';

export type SortKey =
  | 'ticker'
  | 'sector'
  | 'quantity'
  | 'averagePrice'
  | 'currentPrice'
  | 'targetSellPrice'
  | 'targetBuyPrice'
  | 'targetBuyQuantity'
  | 'targetSellQuantity'
  | 'dailyChangePercent'
  | 'totalInvested'
  | 'currentTotal'
  | 'profit'
  | 'totalVariation'
  | 'portfolioWeight';

export type SortDirection = 'ascending' | 'descending';

export interface SortState {
  key: SortKey | null;
  direction: SortDirection;
}

/** Formats a number as a percentage with 1 decimal place (no sign prefix). */
export function formatPortfolioPercent(value: number): string {
  return `${value.toFixed(1)}%`;
}

/** Keeps quantity cells compact while preserving the full value in the hover title. */
export function formatCompactQuantity(value: number): string {
  const formatted = formatQuantity(value);
  return formatted.length > 5 ? `${formatted.slice(0, 5)}…` : formatted;
}

/** Returns Tailwind text-color classes based on sign. */
export function profitColorClass(value: number | null): string {
  if (value === null) return 'text-muted-foreground';
  if (value > 0) return 'text-green-600 dark:text-green-400';
  if (value < 0) return 'text-red-600 dark:text-red-400';
  return 'text-foreground';
}

export function hasUsableDailyQuote(investment: InvestmentListItem): boolean {
  const quote = investment.quote;
  return (
    quote !== null &&
    Number.isFinite(quote.currentPrice) &&
    quote.currentPrice > 0 &&
    Number.isFinite(quote.dailyChangePercent) &&
    quote.dailyChangePercent > -100
  );
}

/** Returns true when the investment has no orders (position quantity is "0.00000000"). */
export function hasNoOrders(investment: InvestmentListItem): boolean {
  return parseFloat(investment.position.quantity) === 0;
}

export function compareInvestments(
  left: InvestmentListItem,
  right: InvestmentListItem,
  sort: SortState,
  portfolioCurrentTotal: number,
): number {
  if (sort.key === null) return 0;

  const leftValue = getSortValue(left, sort.key, portfolioCurrentTotal);
  const rightValue = getSortValue(right, sort.key, portfolioCurrentTotal);

  if (leftValue === null) return rightValue === null ? 0 : 1;
  if (rightValue === null) return -1;

  let comparison: number;
  if (typeof leftValue === 'string' && typeof rightValue === 'string') {
    comparison = leftValue.localeCompare(rightValue, 'pt-BR', { sensitivity: 'base' });
  } else if (typeof leftValue === 'number' && typeof rightValue === 'number') {
    comparison = leftValue - rightValue;
  } else {
    comparison = String(leftValue).localeCompare(String(rightValue), 'pt-BR', { sensitivity: 'base' });
  }

  return sort.direction === 'ascending' ? comparison : -comparison;
}

function getSortValue(
  investment: InvestmentListItem,
  sortKey: SortKey,
  portfolioCurrentTotal: number,
): number | string | null {
  const quantity = parseFloat(investment.position.quantity);
  const noOrders = quantity === 0;
  const isManual = isManualPriceAsset(investment);
  const isPrincipal = isPrincipalBasedFixedIncome(investment);
  const averagePrice = parseFloat(investment.position.averagePrice);
  const currentPrice = getInvestmentUnitPrice(investment);
  const totalInvested = noOrders ? null : calculateTotalInvested(quantity, averagePrice);
  const currentTotal = noOrders ? null : getInvestmentCurrentTotal(investment);
  const profit = totalInvested === null ? null : calculateProfit(currentTotal, totalInvested);
  const totalVariation =
    totalInvested === null ? null : calculateTotalVariation(profit, totalInvested);
  const positionValue = currentTotal ?? totalInvested;
  const portfolioWeight =
    positionValue === null ? null : calculatePortfolioWeight(positionValue, portfolioCurrentTotal);

  switch (sortKey) {
    case 'ticker':
      return getInvestmentDisplayName(investment);
    case 'sector':
      return investment.sector;
    case 'quantity':
      return noOrders || isPrincipal ? null : quantity;
    case 'averagePrice':
      return noOrders || isManual ? null : averagePrice;
    case 'currentPrice':
      return currentPrice;
    case 'targetSellPrice':
      return investment.targetSellPrice === null ? null : parseFloat(investment.targetSellPrice);
    case 'targetBuyPrice':
      return investment.targetBuyPrice === null ? null : parseFloat(investment.targetBuyPrice);
    case 'targetBuyQuantity':
      return investment.targetBuyQuantity == null ? null : parseFloat(investment.targetBuyQuantity);
    case 'targetSellQuantity':
      return investment.targetSellQuantity == null ? null : parseFloat(investment.targetSellQuantity);
    case 'dailyChangePercent':
      return noOrders || isManual ? null : (investment.quote?.dailyChangePercent ?? null);
    case 'totalInvested':
      return totalInvested;
    case 'currentTotal':
      return currentTotal;
    case 'profit':
      return profit;
    case 'totalVariation':
      return totalVariation;
    case 'portfolioWeight':
      return portfolioWeight;
  }
}
