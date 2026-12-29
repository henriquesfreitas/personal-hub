import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockQuote, mockQuoteSummary, mockChart } = vi.hoisted(() => ({
  mockQuote: vi.fn(),
  mockQuoteSummary: vi.fn(),
  mockChart: vi.fn(),
}));

vi.mock('yahoo-finance2', () => ({
  default: class MockYahooFinance {
    quote = mockQuote;
    quoteSummary = mockQuoteSummary;
    chart = mockChart;
  },
}));

import {
  fetchRawPriceHistory,
  fetchRawQuote,
  fetchRawSplitEvents,
} from '../lib/yahoo-finance-wrapper.js';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('yahoo-finance-wrapper', () => {
  describe('fetchRawQuote', () => {
    it('returns quote and computed fundamentals including netDebtToEbitda', async () => {
      mockQuote.mockResolvedValueOnce({
        regularMarketPrice: 35.5,
        regularMarketChangePercent: 1.25,
        trailingAnnualDividendYield: 0.065,
      });
      mockQuoteSummary.mockResolvedValueOnce({
        summaryDetail: { trailingPE: 9.4 },
        defaultKeyStatistics: { priceToBook: 1.8 },
        financialData: {
          returnOnEquity: 0.21,
          totalDebt: 500,
          totalCash: 200,
          ebitda: 150,
        },
      });

      const quote = await fetchRawQuote('ITUB3.SA');
      expect(quote).toEqual({
        currentPrice: 35.5,
        dailyChangePercent: 1.25,
        fundamentals: {
          pl: 9.4,
          pvp: 1.8,
          roe: 0.21,
          dividendYield: 0.065,
          netDebtToEbitda: 2,
        },
      });
    });

    it('still returns price when quoteSummary fails, and returns null on invalid price or quote failure', async () => {
      mockQuote.mockResolvedValueOnce({
        regularMarketPrice: 12.3,
        regularMarketChangePercent: -0.5,
      });
      mockQuoteSummary.mockRejectedValueOnce(new Error('summary unavailable'));

      const partial = await fetchRawQuote('PETR4.SA');
      expect(partial).toEqual({
        currentPrice: 12.3,
        dailyChangePercent: -0.5,
        fundamentals: {
          pl: null,
          pvp: null,
          roe: null,
          dividendYield: null,
          netDebtToEbitda: null,
        },
      });

      mockQuote.mockResolvedValueOnce({ regularMarketPrice: undefined, regularMarketChangePercent: 0 });
      mockQuoteSummary.mockResolvedValueOnce(null);
      expect(await fetchRawQuote('BAD.SA')).toBeNull();

      mockQuote.mockRejectedValueOnce(new Error('network error'));
      expect(await fetchRawQuote('ERR.SA')).toBeNull();
    });
  });

  describe('fetchRawPriceHistory', () => {
    it('selects appropriate intervals per range, drops null closes, and returns [] on failure', async () => {
      mockChart.mockResolvedValue({
        quotes: [
          { date: new Date('2026-01-01T12:00:00Z'), close: 10 },
          { date: new Date('2026-01-02T12:00:00Z'), close: null },
          { date: new Date('2026-01-03T12:00:00Z'), close: 11.5 },
        ],
      });

      const hist1D = await fetchRawPriceHistory('WEGE3.SA', '1D');
      expect(hist1D).toHaveLength(2);
      expect(mockChart).toHaveBeenLastCalledWith('WEGE3.SA', expect.objectContaining({ interval: '5m' }));

      await fetchRawPriceHistory('WEGE3.SA', '5D');
      expect(mockChart).toHaveBeenLastCalledWith('WEGE3.SA', expect.objectContaining({ interval: '15m' }));

      await fetchRawPriceHistory('WEGE3.SA', 'YTD');
      expect(mockChart).toHaveBeenLastCalledWith('WEGE3.SA', expect.objectContaining({ interval: '1d' }));

      await fetchRawPriceHistory('WEGE3.SA', '5Y');
      expect(mockChart).toHaveBeenLastCalledWith('WEGE3.SA', expect.objectContaining({ interval: '1wk' }));

      await fetchRawPriceHistory('WEGE3.SA', 'Max');
      expect(mockChart).toHaveBeenLastCalledWith('WEGE3.SA', expect.objectContaining({ interval: '1mo' }));

      mockChart.mockRejectedValueOnce(new Error('chart failed'));
      expect(await fetchRawPriceHistory('WEGE3.SA', '1Y')).toEqual([]);
    });
  });

  describe('fetchRawSplitEvents', () => {
    it('filters valid split events, synthesizes fallback ratio strings, and handles errors', async () => {
      mockChart.mockResolvedValueOnce({
        events: {
          splits: [
            { date: new Date('2026-05-01T00:00:00Z'), numerator: 2, denominator: 1, splitRatio: '2:1' },
            { date: new Date('2026-05-10T00:00:00Z'), numerator: 1, denominator: 10, splitRatio: '' },
            { date: new Date('2026-05-12T00:00:00Z'), numerator: 0, denominator: 1, splitRatio: '0:1' },
          ],
        },
      });

      const splits = await fetchRawSplitEvents('WEGE3.SA', 60);
      expect(splits).toEqual([
        { date: '2026-05-01', numerator: 2, denominator: 1, splitRatio: '2:1' },
        { date: '2026-05-10', numerator: 1, denominator: 10, splitRatio: '1:10' },
      ]);

      mockChart.mockRejectedValueOnce(new Error('timeout'));
      expect(await fetchRawSplitEvents('WEGE3.SA')).toEqual([]);
    });
  });
});
