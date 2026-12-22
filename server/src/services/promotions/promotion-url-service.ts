import type { PromotionStore } from '../../generated/prisma/client.js';
import {
  assertSafePublicUrl,
  matchesDomain,
  parsePublicHttpUrl,
  type DnsLookupFn,
} from '../../lib/http-safe.js';

export type { DnsLookupFn };
export {
  assertSafePublicUrl,
  createSsrfSafeDispatcher,
  fetchWithSsrfProtection,
  isPrivateIpAddress,
  matchesDomain,
  readBoundedText,
  type SsrfSafeFetchOptions,
} from '../../lib/http-safe.js';

export interface ParsedProductUrl {
  normalizedUrl: string;
  store: PromotionStore;
  externalId: string | null;
}

const MAX_URL_LENGTH = 2048;

const AMAZON_HOSTS = new Set(['amazon.com.br', 'amzn.to', 'a.co']);
const MAGALU_HOSTS = new Set(['magazineluiza.com.br', 'magalu.com', 'maga.lu']);

export function detectStoreFromUrl(url: URL): PromotionStore {
  if (matchesDomain(url.hostname, AMAZON_HOSTS)) {
    return 'AMAZON_BR';
  }
  if (matchesDomain(url.hostname, MAGALU_HOSTS)) {
    return 'MAGALU';
  }
  return 'OTHER';
}

export function extractExternalId(url: URL, store: PromotionStore): string | null {
  if (store === 'AMAZON_BR') {
    const match = url.pathname.match(/\/(?:dp|gp\/product|gp\/aw\/d|product)\/([A-Za-z0-9]{10})(?:[/?]|$)/i);
    if (match?.[1]) {
      return match[1].toUpperCase();
    }
    return null;
  }
  if (store === 'MAGALU') {
    const match = url.pathname.match(/\/p\/([A-Za-z0-9]{6,20})(?:\/|$)/i);
    if (match?.[1]) {
      return match[1].toLowerCase();
    }
    return null;
  }
  return null;
}

export function parseProductUrl(rawUrl: string): ParsedProductUrl {
  const parsed = parsePublicHttpUrl(rawUrl, { maxLength: MAX_URL_LENGTH, label: 'Product URL' });
  const store = detectStoreFromUrl(parsed);
  const externalId = extractExternalId(parsed, store);
  return {
    normalizedUrl: parsed.toString(),
    store,
    externalId,
  };
}

/**
 * Validates that a product URL is HTTP/HTTPS, uses port 80/443, has a public
 * hostname, and resolves exclusively to global unicast public IPs.
 */
export async function assertSafeProductUrl(
  rawUrl: string,
  lookupFn?: DnsLookupFn,
): Promise<URL> {
  return assertSafePublicUrl(rawUrl, lookupFn, {
    maxLength: MAX_URL_LENGTH,
    label: 'Product URL',
  });
}
