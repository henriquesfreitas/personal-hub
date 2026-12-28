import { request } from './api-client';
import type {
  ArchivedInvestmentItem,
  FixedIncomeType,
  InvestmentListItem,
  InvestmentRecord,
  MarketQuote,
  TreasuryProduct,
} from '../types/investment';

/**
 * Fetches all active investments enriched with computed position and live market quotes.
 * GET /api/investments
 */
export function fetchActiveInvestments(): Promise<InvestmentListItem[]> {
  return request<InvestmentListItem[]>('/api/investments');
}

/** Fetches active investment records and positions without waiting for market quotes. */
export function fetchActiveInvestmentRecords(): Promise<InvestmentListItem[]> {
  return request<InvestmentListItem[]>('/api/investments/active-data');
}

/** Fetches market quotes separately from the stored investment list. */
export function fetchActiveInvestmentQuotes(
  signal?: AbortSignal,
): Promise<Record<string, MarketQuote | null>> {
  return request<Record<string, MarketQuote | null>>(
    '/api/investments/quotes',
    signal ? { signal } : {},
  );
}

export interface HistoricalPricePoint {
  date: string;
  price: number;
}

export type PriceHistoryRange = '1D' | '5D' | '1M' | '6M' | 'YTD' | '1Y' | '5Y' | 'Max';

const MAX_CONCURRENT_PRICE_HISTORY_REQUESTS = 6;
let activePriceHistoryRequests = 0;
const priceHistoryQueue: Array<() => void> = [];

function enqueuePriceHistoryRequest<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const run = () => {
      activePriceHistoryRequests += 1;
      task()
        .then(resolve, reject)
        .finally(() => {
          activePriceHistoryRequests -= 1;
          const next = priceHistoryQueue.shift();
          if (next) {
            next();
          }
        });
    };

    if (activePriceHistoryRequests < MAX_CONCURRENT_PRICE_HISTORY_REQUESTS) {
      run();
    } else {
      priceHistoryQueue.push(run);
    }
  });
}

export function fetchInvestmentPriceHistory(
  investmentId: string,
  range: PriceHistoryRange,
): Promise<HistoricalPricePoint[]> {
  return enqueuePriceHistoryRequest(() =>
    request<HistoricalPricePoint[]>(
      `/api/investments/${encodeURIComponent(investmentId)}/price-history?range=${encodeURIComponent(range)}`,
    ),
  );
}

/**
 * Fetches all archived investments with their final computed position.
 * GET /api/investments/archived
 */
export function fetchArchivedInvestments(): Promise<ArchivedInvestmentItem[]> {
  return request<ArchivedInvestmentItem[]>('/api/investments/archived');
}

/**
 * Creates a new investment by ticker and sector, returns the stored record.
 * POST /api/investments
 */
export function createInvestment(ticker: string, sector: string): Promise<InvestmentRecord> {
  return request<InvestmentRecord>('/api/investments', {
    method: 'POST',
    body: JSON.stringify({ ticker, sector }),
  });
}

/**
 * Updates the sector of an existing investment.
 * PATCH /api/investments/:id/sector
 */
export function updateInvestmentSector(id: string, sector: string): Promise<InvestmentRecord> {
  return request<InvestmentRecord>(`/api/investments/${encodeURIComponent(id)}/sector`, {
    method: 'PATCH',
    body: JSON.stringify({ sector }),
  });
}

/** Updates or clears the user-assigned ticker recommendation score. */
export function updateInvestmentRecommendation(
  id: string,
  recommendation: number | null,
): Promise<InvestmentRecord> {
  return request<InvestmentRecord>(`/api/investments/${encodeURIComponent(id)}/recommendation`, {
    method: 'PATCH',
    body: JSON.stringify({ recommendation }),
  });
}

/**
 * Soft-deletes an investment by setting its archivedAt timestamp.
 * PATCH /api/investments/:id/archive
 */
export function archiveInvestment(id: string): Promise<InvestmentRecord> {
  return request<InvestmentRecord>(`/api/investments/${encodeURIComponent(id)}/archive`, {
    method: 'PATCH',
  });
}

/**
 * Updates the target sell/buy prices and intended quantities for an investment.
 * Pass null for a field to clear it.
 * PATCH /api/investments/:id/target-prices
 */
export function updateTargetPrices(
  id: string,
  data: {
    targetSellPrice?: number | null;
    targetBuyPrice?: number | null;
    targetBuyQuantity?: number | null;
    targetSellQuantity?: number | null;
  },
): Promise<InvestmentRecord> {
  return request<InvestmentRecord>(`/api/investments/${encodeURIComponent(id)}/target-prices`, {
    method: 'PATCH',
    body: JSON.stringify(data),
  });
}

/**
 * Fetches the catalog of available Tesouro Direto products.
 * GET /api/treasury-products
 */
export function fetchTreasuryProducts(): Promise<TreasuryProduct[]> {
  return request<TreasuryProduct[]>('/api/treasury-products');
}

/**
 * Creates a new TREASURY investment from a treasury product catalog entry.
 * POST /api/investments (type: "TREASURY")
 */
export function createTreasuryInvestment(treasuryProductId: string): Promise<InvestmentRecord> {
  return request<InvestmentRecord>('/api/investments', {
    method: 'POST',
    body: JSON.stringify({ type: 'TREASURY', treasuryProductId }),
  });
}

/** Payload for creating a new FIXED_INCOME investment (CDB, LCI, LCA, Debênture). */
export interface CreateFixedIncomeInvestmentPayload {
  fixedIncomeType: FixedIncomeType;
  displayName: string;
  ticker?: string;
}

/**
 * Creates a new FIXED_INCOME investment (CDB, LCI, LCA, or Debênture).
 * POST /api/investments (type: "FIXED_INCOME")
 */
export function createFixedIncomeInvestment(
  payload: CreateFixedIncomeInvestmentPayload,
): Promise<InvestmentRecord> {
  return request<InvestmentRecord>('/api/investments', {
    method: 'POST',
    body: JSON.stringify({
      type: 'FIXED_INCOME',
      fixedIncomeType: payload.fixedIncomeType,
      displayName: payload.displayName,
      ...(payload.ticker ? { ticker: payload.ticker } : {}),
    }),
  });
}

/**
 * Updates the manually-entered current value of a non-STOCK investment.
 * Pass null to clear it (UI will show N/A).
 * PATCH /api/investments/:id/current-value
 */
export function updateCurrentValue(
  id: string,
  currentValue: number | null,
): Promise<InvestmentRecord> {
  return request<InvestmentRecord>(`/api/investments/${encodeURIComponent(id)}/current-value`, {
    method: 'PATCH',
    body: JSON.stringify({ currentValue }),
  });
}

/**
 * Toggles explicit corporate events monitoring for an active STOCK investment.
 * PATCH /api/investments/:id/corporate-event-monitoring
 */
export function updateCorporateEventMonitoring(
  id: string,
  monitorCorporateEvents: boolean,
): Promise<InvestmentRecord> {
  return request<InvestmentRecord>(
    `/api/investments/${encodeURIComponent(id)}/corporate-event-monitoring`,
    {
      method: 'PATCH',
      body: JSON.stringify({ monitorCorporateEvents }),
    },
  );
}
