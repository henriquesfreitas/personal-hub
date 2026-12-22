import YahooFinance from 'yahoo-finance2';
import type { MarketQuote } from '../types/investment.js';

/**
 * Thin wrapper around yahoo-finance2.
 * Isolated here so the rest of the app never imports yahoo-finance2 directly —
 * tests can mock this module instead of the third-party package.
 *
 * yahoo-finance2 v4 changed the API: the default export is now a class.
 * Must instantiate with `new YahooFinance()` before calling methods.
 *
 * @example
 *   const quote = await fetchRawQuote('ITUB3.SA');
 */
const yf = new YahooFinance({ suppressNotices: ['yahooSurvey'] });

export async function fetchRawQuote(
  symbol: string,
): Promise<MarketQuote | null> {
  try {
    const [result, summary] = await Promise.all([
      yf.quote(symbol),
      yf.quoteSummary(symbol, {
        modules: ['summaryDetail', 'defaultKeyStatistics', 'financialData'],
      }).catch(() => null),
    ]);

    const price: unknown = result.regularMarketPrice;
    const change: unknown = result.regularMarketChangePercent;

    if (typeof price !== 'number' || typeof change !== 'number') return null;

    const stats = summary?.defaultKeyStatistics;
    const financial = summary?.financialData;
    const detail = summary?.summaryDetail;
    const trailingPe = detail?.trailingPE ?? stats?.trailingPE;
    const totalDebt = financial?.totalDebt;
    const totalCash = financial?.totalCash;
    const ebitda = financial?.ebitda;
    const netDebtToEbitda = totalDebt != null && totalCash != null && ebitda != null && ebitda !== 0
      ? (totalDebt - totalCash) / ebitda
      : null;

    const rawDividendYield: unknown = result.trailingAnnualDividendYield;

    return {
      currentPrice: price,
      dailyChangePercent: change,
      fundamentals: {
        pl: typeof trailingPe === 'number' ? trailingPe : null,
        pvp: stats?.priceToBook ?? null,
        roe: financial?.returnOnEquity ?? null,
        dividendYield: typeof rawDividendYield === 'number' ? rawDividendYield : null,
        netDebtToEbitda,
      },
    };
  } catch {
    // Any network / invalid-ticker error → return null (graceful degradation)
    return null;
  }
}

export interface HistoricalPricePoint {
  date: string;
  price: number;
}

export type PriceHistoryRange = '1D' | '5D' | '1M' | '6M' | 'YTD' | '1Y' | '5Y' | 'Max';

/** Fetches historical prices at a granularity suited to the selected period. */
export async function fetchRawPriceHistory(
  symbol: string,
  range: PriceHistoryRange = '1Y',
): Promise<HistoricalPricePoint[]> {
  try {
    const now = new Date();
    const period1 = new Date(now);
    const daysByRange: Partial<Record<PriceHistoryRange, number>> = {
      '1D': 1, '5D': 5, '1M': 30, '6M': 182, '1Y': 365, '5Y': 1825,
    };
    if (range === 'YTD') period1.setMonth(0, 1);
    else if (range === 'Max') period1.setFullYear(1970, 0, 1);
    else period1.setDate(period1.getDate() - (daysByRange[range] ?? 365));
    const interval = range === '1D' ? '5m'
      : range === '5D' ? '15m'
        : range === '5Y' ? '1wk'
          : range === 'Max' ? '1mo' : '1d';
    const result = await yf.chart(symbol, {
      period1,
      interval,
    });
    return result.quotes.flatMap((point) =>
      point.close !== null ? [{ date: point.date.toISOString(), price: point.close }] : [],
    );
  } catch {
    return [];
  }
}

export interface YahooSplitEvent {
  /** ISO date YYYY-MM-DD of the split/reverse-split ex-date. */
  date: string;
  numerator: number;
  denominator: number;
  splitRatio: string;
}

/**
 * Fetches recent stock split / reverse-split events from Yahoo Finance chart API.
 * Gracefully degrades to an empty array on network or invalid-ticker errors.
 */
export async function fetchRawSplitEvents(
  symbol: string,
  lookbackDays = 30,
): Promise<YahooSplitEvent[]> {
  try {
    const period1 = new Date();
    period1.setDate(period1.getDate() - Math.max(1, lookbackDays));
    const result = await yf.chart(symbol, {
      period1,
      interval: '1d',
      events: 'split',
    });
    const rawSplits = result.events?.splits ?? [];
    return rawSplits
      .filter(
        (item) =>
          Number.isFinite(item.numerator) &&
          Number.isFinite(item.denominator) &&
          item.numerator > 0 &&
          item.denominator > 0 &&
          item.date instanceof Date &&
          !Number.isNaN(item.date.getTime()),
      )
      .map((item) => ({
        date: item.date.toISOString().slice(0, 10),
        numerator: item.numerator,
        denominator: item.denominator,
        splitRatio: item.splitRatio || `${String(item.numerator)}:${String(item.denominator)}`,
      }));
  } catch {
    return [];
  }
}
