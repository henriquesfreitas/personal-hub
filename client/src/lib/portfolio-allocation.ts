import type { InvestmentListItem } from '@/types/investment';
import {
  getInvestmentCurrentTotal,
  getInvestmentDisplayName,
  getInvestmentUnitPrice,
  isFixedIncomeSector,
} from '@/lib/investment-helpers';

export const ALLOCATION_GROUPS = [
  { name: 'Renda Fixa', color: '#2563eb' },
  { name: 'FIIs', color: '#16a34a' },
  { name: 'ETF', color: '#ca8a04' },
  { name: 'BDRs', color: '#9333ea' },
  { name: 'Criptomoedas', color: '#ea580c' },
  { name: 'Stocks', color: '#0891b2' },
] as const;

export type AllocationGroupName = (typeof ALLOCATION_GROUPS)[number]['name'];

export interface AllocationGroup {
  name: AllocationGroupName;
  color: string;
  value: number;
}

export interface SectorAllocation {
  name: string;
  value: number;
}

export interface InvestmentImpact {
  ticker: string;
  value: number;
}

export interface AllocationProjection {
  allocation: AllocationGroup[];
  hasUnpricedPlans: boolean;
  impacts: Map<AllocationGroupName, InvestmentImpact[]>;
}

export interface AllocationChange {
  value: number;
  impacts: InvestmentImpact[];
}

export function investmentGroup(investment: InvestmentListItem): AllocationGroupName {
  if (
    investment.type === 'TREASURY' ||
    investment.type === 'FIXED_INCOME' ||
    isFixedIncomeSector(investment.sector)
  ) {
    return 'Renda Fixa';
  }
  if (
    investment.sector === 'FIIs' ||
    investment.sector?.startsWith('FIIs — ') ||
    investment.sector === 'Fiagros'
  ) {
    return 'FIIs';
  }
  if (investment.sector === 'ETFs') return 'ETF';
  if (investment.sector === 'BDRs') return 'BDRs';
  if (investment.sector === 'Criptomoedas') return 'Criptomoedas';
  return 'Stocks';
}

function currentUnitPrice(investment: InvestmentListItem): number | null {
  const value = getInvestmentUnitPrice(investment);
  return value !== null && Number.isFinite(value) ? value : null;
}

export function positionValue(investment: InvestmentListItem): number {
  const currentTotal = getInvestmentCurrentTotal(investment);
  if (currentTotal !== null && Number.isFinite(currentTotal)) return currentTotal;
  const quantity = Number(investment.position.quantity);
  const averagePrice = Number(investment.position.averagePrice);
  return quantity * averagePrice;
}

export function buildAllocation(totals: Map<AllocationGroupName, number>): AllocationGroup[] {
  return ALLOCATION_GROUPS.map((group) => ({ ...group, value: totals.get(group.name) ?? 0 })).filter(
    (group) => group.value > 0,
  );
}

export function computeCurrentAllocation(investments: readonly InvestmentListItem[]): AllocationGroup[] {
  const totals = new Map<AllocationGroupName, number>(ALLOCATION_GROUPS.map(({ name }) => [name, 0]));
  for (const investment of investments) {
    const group = investmentGroup(investment);
    totals.set(group, (totals.get(group) ?? 0) + positionValue(investment));
  }
  return buildAllocation(totals);
}

export function createAllocationProjection(
  investments: readonly InvestmentListItem[],
): AllocationProjection {
  const totals = new Map<AllocationGroupName, number>(ALLOCATION_GROUPS.map(({ name }) => [name, 0]));
  const impacts = new Map<AllocationGroupName, InvestmentImpact[]>();
  let hasUnpricedPlans = false;

  for (const investment of investments) {
    const group = investmentGroup(investment);
    const quantity = Number(investment.position.quantity);
    const buyQuantity = Number(investment.targetBuyQuantity ?? 0);
    const sellQuantity = Number(investment.targetSellQuantity ?? 0);
    const hasBuyPlan = Number.isFinite(buyQuantity) && buyQuantity > 0;
    const hasSellPlan = Number.isFinite(sellQuantity) && sellQuantity > 0;
    const unitPrice = currentUnitPrice(investment);
    let value = positionValue(investment);
    let transactionImpact = 0;

    if (hasBuyPlan || hasSellPlan) {
      if (unitPrice === null) {
        hasUnpricedPlans = true;
      } else {
        if (hasBuyPlan) transactionImpact += buyQuantity * unitPrice;
        if (hasSellPlan) transactionImpact -= Math.min(sellQuantity, Math.max(0, quantity)) * unitPrice;
        value += transactionImpact;
      }
    }

    totals.set(group, (totals.get(group) ?? 0) + Math.max(0, value));
    if (transactionImpact !== 0) {
      impacts.set(group, [
        ...(impacts.get(group) ?? []),
        { ticker: getInvestmentDisplayName(investment), value: transactionImpact },
      ]);
    }
  }

  return { allocation: buildAllocation(totals), hasUnpricedPlans, impacts };
}

export function computeAllocationChanges(
  current: readonly AllocationGroup[],
  projection: AllocationProjection,
): Map<AllocationGroupName, AllocationChange> {
  const currentValues = new Map<AllocationGroupName, number>(
    current.map((group) => [group.name, group.value]),
  );
  const projectedValues = new Map<AllocationGroupName, number>(
    projection.allocation.map((group) => [group.name, group.value]),
  );
  const changes = new Map<AllocationGroupName, AllocationChange>();

  for (const group of ALLOCATION_GROUPS) {
    const impacts = projection.impacts.get(group.name) ?? [];
    if (impacts.length > 0) {
      changes.set(group.name, {
        value: (projectedValues.get(group.name) ?? 0) - (currentValues.get(group.name) ?? 0),
        impacts,
      });
    }
  }

  return changes;
}

export function computeSectorAllocations(
  investments: readonly InvestmentListItem[],
  selectedGroup: AllocationGroupName | null,
): SectorAllocation[] {
  if (!selectedGroup) return [];
  const totals = new Map<string, number>();
  for (const investment of investments) {
    if (investmentGroup(investment) !== selectedGroup) continue;
    const sector = investment.sector?.trim() || 'Unclassified';
    totals.set(sector, (totals.get(sector) ?? 0) + positionValue(investment));
  }
  return [...totals.entries()]
    .map(([name, value]) => ({ name, value }))
    .filter((sector) => sector.value > 0)
    .sort((a, b) => b.value - a.value || a.name.localeCompare(b.name));
}
