import { assertSafePublicUrl, type DnsLookupFn } from './promotion-url-service.js';
import { detectBlockedPage } from './promotion-price-parsers.js';
import { sanitizeErrorMessage } from './promotion-price-fetcher.js';
import {
  buildCouponFingerprint,
  parseMelhoresCartoesHtml,
  parsePelandoStoreHtml,
} from './promotion-coupon-parsers.js';
import type {
  CouponSourceFetchLog,
  ScrapedCoupon,
  StoreCouponTarget,
} from './promotion-coupon-types.js';

export const MELHORES_CARTOES_COUPONS_URL =
  'https://www.melhorescartoes.com.br/cupom-desconto.html';

export function buildPelandoStoreUrl(slug: string): string {
  return `https://www.pelando.com.br/cupons-de-descontos/${encodeURIComponent(slug)}`;
}

export interface CouponFetcherDeps {
  fetchFn?: typeof fetch;
  dnsLookup?: DnsLookupFn;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
  delayMs?: number;
}

export interface FetchCouponsResult {
  coupons: ScrapedCoupon[];
  sourceLogs: CouponSourceFetchLog[];
}

const REQUEST_TIMEOUT_MS = 18_000;
const MAX_REDIRECTS = 5;
const MAX_BODY_BYTES = 3 * 1024 * 1024;

const BROWSER_LIKE_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
  'Cache-Control': 'no-cache',
};

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) {
    const text = await response.text();
    return text.slice(0, maxBytes);
  }
  const reader = response.body.getReader() as ReadableStreamDefaultReader<Uint8Array>;
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    for (;;) {
      const readResult = await reader.read();
      if (readResult.done) break;
      const value = readResult.value;
      const remaining = maxBytes - total;
      if (remaining <= 0) break;
      if (value.byteLength <= remaining) {
        chunks.push(value);
        total += value.byteLength;
      } else {
        chunks.push(value.subarray(0, remaining));
        total += remaining;
        break;
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(combined);
}

interface RawPageFetchResult {
  status: 'OK' | 'BLOCKED' | 'ERROR';
  httpStatus: number | null;
  html: string;
  provider: string;
  errorMessage: string | null;
}

async function fetchPublicHtmlDirect(
  url: string,
  deps: CouponFetcherDeps,
): Promise<RawPageFetchResult> {
  const fetchFn = deps.fetchFn ?? fetch;
  let currentUrl = url;

  try {
    let response: Response | null = null;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const safeUrl = await assertSafePublicUrl(currentUrl, deps.dnsLookup);
      response = await fetchFn(safeUrl.toString(), {
        method: 'GET',
        headers: BROWSER_LIKE_HEADERS,
        redirect: 'manual',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) {
          return {
            status: 'ERROR',
            httpStatus: response.status,
            html: '',
            provider: 'direct',
            errorMessage: `Redirect response (HTTP ${String(response.status)}) had no Location header`,
          };
        }
        if (hop === MAX_REDIRECTS) {
          return {
            status: 'ERROR',
            httpStatus: response.status,
            html: '',
            provider: 'direct',
            errorMessage: 'Too many redirects while fetching coupon page',
          };
        }
        currentUrl = new URL(location, safeUrl).toString();
        continue;
      }
      break;
    }

    if (!response) {
      return {
        status: 'ERROR',
        httpStatus: null,
        html: '',
        provider: 'direct',
        errorMessage: 'No HTTP response received from coupon source',
      };
    }

    const html = await readBoundedText(response, MAX_BODY_BYTES);
    const blocked = detectBlockedPage(response.status, html);
    if (blocked) {
      return {
        status: 'BLOCKED',
        httpStatus: response.status,
        html,
        provider: 'direct',
        errorMessage: blocked,
      };
    }
    if (response.status < 200 || response.status >= 400) {
      return {
        status: 'ERROR',
        httpStatus: response.status,
        html,
        provider: 'direct',
        errorMessage: `Coupon source returned HTTP ${String(response.status)}`,
      };
    }

    return {
      status: 'OK',
      httpStatus: response.status,
      html,
      provider: 'direct',
      errorMessage: null,
    };
  } catch (error: unknown) {
    const raw = error instanceof Error ? error.message : String(error);
    return {
      status: 'ERROR',
      httpStatus: null,
      html: '',
      provider: 'direct',
      errorMessage: sanitizeErrorMessage(raw, []),
    };
  }
}

async function fetchPublicHtmlViaScraperApi(
  url: string,
  apiKey: string,
  deps: CouponFetcherDeps,
): Promise<RawPageFetchResult> {
  const fetchFn = deps.fetchFn ?? fetch;
  try {
    await assertSafePublicUrl(url, deps.dnsLookup);
  } catch (error: unknown) {
    const raw = error instanceof Error ? error.message : String(error);
    return {
      status: 'ERROR',
      httpStatus: null,
      html: '',
      provider: 'scraperapi',
      errorMessage: sanitizeErrorMessage(raw, [apiKey]),
    };
  }

  const params = new URLSearchParams({
    api_key: apiKey,
    url,
    country_code: 'br',
  });

  try {
    const response = await fetchFn(`https://api.scraperapi.com/?${params.toString()}`, {
      method: 'GET',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS * 2),
    });
    const html = await readBoundedText(response, MAX_BODY_BYTES);
    const blocked = detectBlockedPage(response.status, html);
    if (blocked) {
      return {
        status: 'BLOCKED',
        httpStatus: response.status,
        html,
        provider: 'scraperapi',
        errorMessage: sanitizeErrorMessage(blocked, [apiKey]),
      };
    }
    if (response.status < 200 || response.status >= 400) {
      return {
        status: 'ERROR',
        httpStatus: response.status,
        html,
        provider: 'scraperapi',
        errorMessage: `ScraperAPI returned HTTP ${String(response.status)}`,
      };
    }
    return {
      status: 'OK',
      httpStatus: response.status,
      html,
      provider: 'scraperapi',
      errorMessage: null,
    };
  } catch (error: unknown) {
    const raw = error instanceof Error ? error.message : String(error);
    return {
      status: 'ERROR',
      httpStatus: null,
      html: '',
      provider: 'scraperapi',
      errorMessage: sanitizeErrorMessage(raw, [apiKey]),
    };
  }
}

async function fetchCouponHtmlWithFallback(
  url: string,
  deps: CouponFetcherDeps,
): Promise<RawPageFetchResult> {
  const direct = await fetchPublicHtmlDirect(url, deps);
  if (direct.status === 'OK') return direct;

  const env = deps.env ?? process.env;
  const scraperApiKey = env['SCRAPER_API_KEY']?.trim();
  if (!scraperApiKey) return direct;

  const fallback = await fetchPublicHtmlViaScraperApi(url, scraperApiKey, deps);
  return fallback.status === 'OK' ? fallback : direct;
}

function mergeCoupons(existing: ScrapedCoupon, incoming: ScrapedCoupon): ScrapedCoupon {
  const categories = Array.from(new Set([...existing.categories, ...incoming.categories]));
  const description =
    (incoming.description?.length ?? 0) > (existing.description?.length ?? 0)
      ? incoming.description
      : existing.description;
  const discountType =
    existing.discountType !== 'UNKNOWN' ? existing.discountType : incoming.discountType;
  const discountValue = existing.discountValue ?? incoming.discountValue;
  const minSpend = existing.minSpend ?? incoming.minSpend;
  const maxDiscount = existing.maxDiscount ?? incoming.maxDiscount;
  const expiresAt = existing.expiresAt ?? incoming.expiresAt;

  return {
    ...existing,
    description,
    categories,
    discountType,
    discountValue,
    minSpend,
    maxDiscount,
    expiresAt,
  };
}

/**
 * Fetches active coupons from Melhores Cartões (once) and Pelando (once per unique active store),
 * filtering to the target stores and deduplicating coupons sharing the same store + code.
 */
export async function fetchCouponsForStores(
  targets: StoreCouponTarget[],
  deps: CouponFetcherDeps = {},
): Promise<FetchCouponsResult> {
  const uniqueTargetsByKey = new Map<string, StoreCouponTarget>();
  for (const target of targets) {
    if (target.storeKey && target.storeKey !== 'other' && !uniqueTargetsByKey.has(target.storeKey)) {
      uniqueTargetsByKey.set(target.storeKey, target);
    }
  }

  const activeTargets = Array.from(uniqueTargetsByKey.values());
  if (activeTargets.length === 0) {
    return { coupons: [], sourceLogs: [] };
  }

  const nowFn = deps.now ?? (() => new Date());
  const delayMs = deps.delayMs ?? 500;
  const sourceLogs: CouponSourceFetchLog[] = [];
  const deduped = new Map<string, ScrapedCoupon>();

  const addCoupon = (coupon: ScrapedCoupon): void => {
    const existing = deduped.get(coupon.fingerprint);
    if (existing) {
      deduped.set(coupon.fingerprint, mergeCoupons(existing, coupon));
    } else {
      deduped.set(coupon.fingerprint, coupon);
    }
  };

  // Build lookup from Melhores Cartões slug -> canonical StoreCouponTarget
  const mcSlugToTarget = new Map<string, StoreCouponTarget>();
  for (const target of activeTargets) {
    for (const slug of target.melhoresCartoesSlugs) {
      mcSlugToTarget.set(slug.toLowerCase(), target);
    }
  }

  // 1. Melhores Cartões (single page covers all stores)
  const mcPage = await fetchCouponHtmlWithFallback(MELHORES_CARTOES_COUPONS_URL, deps);
  if (mcPage.status === 'OK') {
    const allMcCoupons = parseMelhoresCartoesHtml(mcPage.html, nowFn(), MELHORES_CARTOES_COUPONS_URL);
    let matchedStoreCount = 0;
    for (const coupon of allMcCoupons) {
      const target = mcSlugToTarget.get(coupon.storeKey.toLowerCase());
      if (!target) continue;
      matchedStoreCount += 1;
      const canonicalFingerprint = buildCouponFingerprint(
        target.storeKey,
        'MELHORES_CARTOES',
        coupon.code,
        coupon.fingerprint.split(':').slice(2).join(':') || coupon.title.slice(0, 40),
      );
      addCoupon({
        ...coupon,
        storeKey: target.storeKey,
        storeName: target.displayName,
        fingerprint: canonicalFingerprint,
      });
    }
    sourceLogs.push({
      source: 'MELHORES_CARTOES',
      target: MELHORES_CARTOES_COUPONS_URL,
      storeKey: null,
      status: 'OK',
      couponsFound: matchedStoreCount,
      provider: mcPage.provider,
      errorMessage: null,
    });
  } else {
    sourceLogs.push({
      source: 'MELHORES_CARTOES',
      target: MELHORES_CARTOES_COUPONS_URL,
      storeKey: null,
      status: mcPage.status,
      couponsFound: 0,
      provider: mcPage.provider,
      errorMessage: mcPage.errorMessage,
    });
  }

  // 2. Pelando (one page per unique active store with a known Pelando slug)
  const pelandoTargets = activeTargets.filter(
    (target): target is StoreCouponTarget & { pelandoSlug: string } => Boolean(target.pelandoSlug),
  );
  for (const [index, target] of pelandoTargets.entries()) {
    if (index > 0 || sourceLogs.length > 0) {
      await sleep(delayMs);
    }
    const url = buildPelandoStoreUrl(target.pelandoSlug);
    const page = await fetchCouponHtmlWithFallback(url, deps);
    if (page.status === 'OK') {
      const storeCoupons = parsePelandoStoreHtml(page.html, target.storeKey, target.displayName, url);
      for (const coupon of storeCoupons) {
        addCoupon(coupon);
      }
      sourceLogs.push({
        source: 'PELANDO',
        target: url,
        storeKey: target.storeKey,
        status: 'OK',
        couponsFound: storeCoupons.length,
        provider: page.provider,
        errorMessage: null,
      });
    } else {
      sourceLogs.push({
        source: 'PELANDO',
        target: url,
        storeKey: target.storeKey,
        status: page.status,
        couponsFound: 0,
        provider: page.provider,
        errorMessage: page.errorMessage,
      });
    }
  }

  return {
    coupons: Array.from(deduped.values()),
    sourceLogs,
  };
}
