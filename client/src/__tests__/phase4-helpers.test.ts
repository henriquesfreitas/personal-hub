import { describe, expect, it } from 'vitest';
import {
  computeMonthSettlement,
  defaultBillMonth,
  groupBillsByMonth,
} from '../lib/bills-settlement';
import {
  computeAllocationChanges,
  computeCurrentAllocation,
  computeSectorAllocations,
  createAllocationProjection,
} from '../lib/portfolio-allocation';
import { computeOrderSellMetrics, isFiiSector, summarizeFiiSales } from '../lib/fii-sales';
import { detectStorePreview } from '../i18n/promotions';
import type { Bill } from '../types/bill';
import type { InvestmentListItem } from '../types/investment';
import type { OrderWithTicker } from '../types/order';

function makeBill(overrides: Partial<Bill>): Bill {
  return {
    id: overrides.id ?? 'bill-1',
    amount: overrides.amount ?? '100.00',
    type: overrides.type ?? 'ENERGY',
    detail: overrides.detail ?? null,
    billDate: overrides.billDate ?? '2026-12-01',
    paidBy: overrides.paidBy ?? 'HENRIQUE',
    responsibleBy: overrides.responsibleBy ?? null,
    isPaid: overrides.isPaid ?? true,
    createdAt: overrides.createdAt ?? '2026-12-01T12:00:00.000Z',
    updatedAt: overrides.updatedAt ?? '2026-12-01T12:00:00.000Z',
  };
}

function makeInvestment(overrides: Partial<InvestmentListItem>): InvestmentListItem {
  return {
    id: overrides.id ?? 'inv-1',
    ticker: overrides.ticker ?? 'PETR4',
    type: overrides.type ?? 'STOCK',
    sector: overrides.sector ?? 'Petróleo',
    archivedAt: null,
    targetSellPrice: null,
    targetBuyPrice: null,
    targetBuyQuantity: overrides.targetBuyQuantity ?? null,
    targetSellQuantity: overrides.targetSellQuantity ?? null,
    recommendation: null,
    currentValue: overrides.currentValue ?? null,
    displayName: overrides.displayName ?? null,
    fixedIncomeType: overrides.fixedIncomeType ?? null,
    treasuryProductId: null,
    treasuryProductName: null,
    monitorCorporateEvents: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    position: overrides.position ?? { quantity: '10', averagePrice: '30' },
    quote: overrides.quote ?? { currentPrice: 40, dailyChangePercent: 0 },
  };
}

describe('bills-settlement', () => {
  it('defaults to the previous month during the first 10 days of a month', () => {
    expect(defaultBillMonth(new Date(2026, 11, 5, 12, 0, 0))).toBe('2026-11');
    expect(defaultBillMonth(new Date(2026, 11, 11, 12, 0, 0))).toBe('2026-12');
  });

  it('groups bills and computes equal-split + full-reimbursement settlement', () => {
    const groups = groupBillsByMonth(
      [
        makeBill({ id: '1', amount: '200.00', paidBy: 'HENRIQUE', responsibleBy: null }),
        makeBill({ id: '2', amount: '100.00', paidBy: 'HENRIQUE', responsibleBy: 'AMANDA' }),
        makeBill({ id: '3', amount: '50.00', type: 'RECEIVED', paidBy: 'HENRIQUE' }),
      ],
      'en',
    );
    expect(groups).toHaveLength(1);
    const settlement = computeMonthSettlement(groups[0]!);
    // Equal split pool for Henrique: 200 - 50 = 150 -> Amanda owes 75 + 100 full = 175
    expect(settlement.payer).toBe('AMANDA');
    expect(settlement.settlementCents).toBe(17500);
  });
});

describe('portfolio-allocation', () => {
  it('computes current, projected, change, and sector allocations', () => {
    const stock = makeInvestment({
      id: '1',
      ticker: 'ITUB4',
      sector: 'Bancos',
      position: { quantity: '10', averagePrice: '20' },
      quote: { currentPrice: 30, dailyChangePercent: 0 },
      targetBuyQuantity: '5',
    });
    const fii = makeInvestment({
      id: '2',
      ticker: 'HGLG11',
      sector: 'FIIs — Logística',
      position: { quantity: '2', averagePrice: '150' },
      quote: { currentPrice: 160, dailyChangePercent: 0 },
    });

    const current = computeCurrentAllocation([stock, fii]);
    const projection = createAllocationProjection([stock, fii]);
    const changes = computeAllocationChanges(current, projection);
    const stockSectors = computeSectorAllocations([stock, fii], 'Stocks');

    expect(current.find((g) => g.name === 'Stocks')?.value).toBe(300);
    expect(current.find((g) => g.name === 'FIIs')?.value).toBe(320);
    expect(projection.hasUnpricedPlans).toBe(false);
    expect(changes.get('Stocks')?.value).toBe(150);
    expect(stockSectors).toEqual([{ name: 'Bancos', value: 300 }]);
  });
});

describe('fii-sales', () => {
  it('identifies FII sectors and calculates realized profit', () => {
    expect(isFiiSector('FIIs')).toBe(true);
    expect(isFiiSector('FIIs — Logística')).toBe(true);
    expect(isFiiSector('Bancos')).toBe(false);

    const orders: OrderWithTicker[] = [
      {
        id: 'o1',
        investmentId: 'inv-1',
        ticker: 'HGLG11',
        sector: 'FIIs — Logística',
        type: 'SELL',
        quantity: '10',
        price: '170',
        averagePriceAtSell: '150',
        orderDate: '2026-12-10',
        contractedRate: null,
        code: null,
        maturityDate: null,
        createdAt: '2026-12-10T12:00:00.000Z',
      },
    ];

    expect(computeOrderSellMetrics(orders[0]!).profit).toBe(200);
    const summary = summarizeFiiSales(orders);
    expect(summary.totalSold).toBe(1700);
    expect(summary.totalInvested).toBe(1500);
    expect(summary.realizedProfit).toBe(200);
  });
});

describe('detectStorePreview', () => {
  it('matches subdomains, trailing dots, and rejects non-HTTP schemes', () => {
    expect(detectStorePreview('https://www.amazon.com.br/dp/B09TMN58KL')).toBe('AMAZON_BR');
    expect(detectStorePreview('https://sub.amzn.to./abc')).toBe('AMAZON_BR');
    expect(detectStorePreview('https://www.maga.lu/xyz')).toBe('MAGALU');
    expect(detectStorePreview('javascript:alert(1)')).toBeNull();
    expect(detectStorePreview('https://example.com/item')).toBe('OTHER');
  });
});
