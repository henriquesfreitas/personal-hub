import { fetchRawQuote } from '../lib/yahoo-finance-wrapper.js';
import type { MarketQuote } from '../types/investment.js';

/** Cached entry: value + expiry timestamp (ms). */
interface CacheEntry {
  value: MarketQuote;
  expiresAt: number;
}

const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const MAX_CACHE_ENTRIES = 500;
const MAX_CONCURRENT_FETCHES = 5;

const quoteCache = new Map<string, CacheEntry>();
const inFlightRequests = new Map<string, Promise<MarketQuote | null>>();

function pruneExpiredAndEnforceLimit(now: number): void {
  for (const [key, entry] of quoteCache.entries()) {
    if (now >= entry.expiresAt) {
      quoteCache.delete(key);
    }
  }
  while (quoteCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = quoteCache.keys().next().value;
    if (oldestKey === undefined) break;
    quoteCache.delete(oldestKey);
  }
}

/**
 * Returns the Yahoo Finance ticker symbol for a given user-provided ticker.
 * Rule: if the ticker has no dot suffix, append ".SA" (Brazilian B3 stocks).
 * Tickers that already carry a suffix (e.g. "BTC-USD", "AAPL") are used as-is.
 */
export function resolveYahooSymbol(ticker: string): string {
  return ticker.includes('.') ? ticker : `${ticker}.SA`;
}

/**
 * Fetches a single quote with a bounded 5-minute LRU/TTL in-memory cache and
 * in-flight request coalescing so concurrent callers share one Yahoo request.
 * Returns null on network failure or invalid ticker.
 */
export async function fetchQuote(ticker: string): Promise<MarketQuote | null> {
  const symbol = resolveYahooSymbol(ticker);
  const now = Date.now();
  const cached = quoteCache.get(symbol);

  if (cached !== undefined) {
    if (now < cached.expiresAt) {
      // Refresh LRU insertion order on hit.
      quoteCache.delete(symbol);
      quoteCache.set(symbol, cached);
      return cached.value;
    }
    quoteCache.delete(symbol);
  }

  const existingInFlight = inFlightRequests.get(symbol);
  if (existingInFlight) {
    return existingInFlight;
  }

  const pending = (async (): Promise<MarketQuote | null> => {
    try {
      const quote = await fetchRawQuote(symbol);
      // Cache only usable quotes so transient Yahoo failures retry on the next request.
      if (quote !== null) {
        const writeNow = Date.now();
        pruneExpiredAndEnforceLimit(writeNow);
        quoteCache.set(symbol, { value: quote, expiresAt: writeNow + CACHE_TTL_MS });
      }
      return quote;
    } finally {
      inFlightRequests.delete(symbol);
    }
  })();

  inFlightRequests.set(symbol, pending);
  return pending;
}

/**
 * Batch-fetches quotes for multiple tickers with bounded concurrency.
 * Individual failures don't affect other tickers — each returns null independently.
 */
export async function fetchQuotes(
  tickers: string[],
  concurrency: number = MAX_CONCURRENT_FETCHES,
): Promise<Map<string, MarketQuote | null>> {
  if (tickers.length === 0) {
    return new Map();
  }

  const results = new Map<string, MarketQuote | null>();
  const workerCount = Math.min(Math.max(1, concurrency), tickers.length);
  let cursor = 0;

  async function worker(): Promise<void> {
    while (cursor < tickers.length) {
      const index = cursor;
      cursor += 1;
      const ticker = tickers[index];
      if (ticker === undefined) continue;
      const quote = await fetchQuote(ticker);
      results.set(ticker, quote);
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}

/** Exposed for testing: clears the in-memory cache and pending map. */
export function clearQuoteCache(): void {
  quoteCache.clear();
  inFlightRequests.clear();
}
