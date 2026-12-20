import {
  fetchRawSplitEvents,
  type YahooSplitEvent,
} from '../../../lib/yahoo-finance-wrapper.js';
import { resolveYahooSymbol } from '../../yahoo-finance-quote-service.js';
import type {
  CorporateEventSourceFetchResult,
  MonitoredInvestmentTarget,
  RawCorporateEventCandidate,
} from '../../../types/corporate-event.js';

export const YAHOO_SPLITS_SOURCE_KEY = 'yahoo_splits' as const;
export const YAHOO_SPLITS_SOURCE_NAME = 'Yahoo Finance Splits';

export interface YahooSplitsSourceOptions {
  lookbackDays?: number;
  fetchSplitEventsImpl?: (symbol: string, lookbackDays?: number) => Promise<YahooSplitEvent[]>;
}

/**
 * Fetches recent splits and reverse splits for all monitored tickers from Yahoo Finance.
 */
export async function fetchYahooSplitCandidates(
  targets: readonly MonitoredInvestmentTarget[],
  options: YahooSplitsSourceOptions = {},
): Promise<CorporateEventSourceFetchResult> {
  const startedAt = Date.now();
  const lookbackDays = options.lookbackDays ?? 30;
  const fetchSplitEvents = options.fetchSplitEventsImpl ?? fetchRawSplitEvents;

  const candidates: RawCorporateEventCandidate[] = [];
  let itemsFetched = 0;
  let failedTickers = 0;

  for (const target of targets) {
    const symbol = resolveYahooSymbol(target.ticker);
    try {
      const splits = await fetchSplitEvents(symbol, lookbackDays);
      itemsFetched += splits.length;

      for (const split of splits) {
        const factor = split.numerator / split.denominator;
        if (!Number.isFinite(factor) || factor <= 0 || Math.abs(factor - 1) < 1e-6) {
          continue;
        }

        const isSplit = factor > 1;
        const typeHint = isSplit ? 'SPLIT' : 'REVERSE_SPLIT';
        const roundedFactor = Math.round(factor * 1e8) / 1e8;
        const actionLabel = isSplit ? 'Desdobramento (Split)' : 'Grupamento (Reverse Split)';

        candidates.push({
          investmentId: target.id,
          ticker: target.ticker,
          sourceKey: YAHOO_SPLITS_SOURCE_KEY,
          sourceName: YAHOO_SPLITS_SOURCE_NAME,
          sourceUrl: `https://finance.yahoo.com/quote/${encodeURIComponent(symbol)}/`,
          typeHint,
          isStructured: true,
          category: typeHint,
          title: `${actionLabel} ${split.splitRatio} — ${target.ticker}`,
          rawDetails: `Yahoo Finance reported ${actionLabel} (${split.splitRatio}, factor ${String(roundedFactor)}) with ex-date ${split.date}.`,
          eventDate: split.date,
          announcedAt: null,
          splitFactorHint: roundedFactor,
          bonusRatioHint: null,
          bonusUnitCostHint: null,
          newTickerHint: null,
          externalProtocolId: null,
        });
      }
    } catch {
      failedTickers += 1;
    }
  }

  const durationMs = Date.now() - startedAt;
  const allFailed = targets.length > 0 && failedTickers === targets.length;
  const status = allFailed ? 'ERROR' : failedTickers > 0 ? 'WARNING' : 'OK';

  return {
    sourceKey: YAHOO_SPLITS_SOURCE_KEY,
    sourceName: YAHOO_SPLITS_SOURCE_NAME,
    status,
    httpStatus: null,
    itemsFetched,
    eventsMatched: candidates.length,
    durationMs,
    warningMessage:
      status === 'WARNING'
        ? `Yahoo Finance splits lookup failed for ${String(failedTickers)} of ${String(targets.length)} ticker(s).`
        : null,
    errorMessage:
      status === 'ERROR'
        ? `Yahoo Finance splits lookup failed for all ${String(targets.length)} ticker(s).`
        : null,
    candidates,
    metadataUpdates: [],
  };
}
