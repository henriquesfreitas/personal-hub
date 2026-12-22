import type { LookupAddress } from 'node:dns';
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';
import { Agent, fetch as undiciFetch, type RequestInit as UndiciRequestInit } from 'undici';
import type { PromotionStore } from '../generated/prisma/client.js';

export interface ParsedProductUrl {
  normalizedUrl: string;
  store: PromotionStore;
  externalId: string | null;
}

export type DnsLookupFn = (
  hostname: string,
  options: { all: true },
) => Promise<Array<{ address: string; family: number }>>;

const MAX_URL_LENGTH = 2048;

const AMAZON_HOSTS = new Set(['amazon.com.br', 'amzn.to', 'a.co']);
const MAGALU_HOSTS = new Set(['magazineluiza.com.br', 'magalu.com', 'maga.lu']);

export function matchesDomain(hostname: string, domains: ReadonlySet<string>): boolean {
  const lower = hostname.trim().toLowerCase().replace(/\.$/, '');
  for (const domain of domains) {
    if (lower === domain || lower.endsWith(`.${domain}`)) {
      return true;
    }
  }
  return false;
}

/**
 * Returns true if the IP address is non-public (private, loopback, link-local,
 * CGNAT, multicast, reserved, NAT64, 6to4, Teredo, IPv4-mapped/compatible
 * private IPv6, or unparseable). Only global unicast addresses return false.
 */
export function isPrivateIpAddress(rawIp: string): boolean {
  const stripped = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const withoutZone = stripped.split('%')[0] ?? stripped;
  if (!withoutZone || !ipaddr.isValid(withoutZone)) {
    return true;
  }

  const parsed = ipaddr.parse(withoutZone);
  if (parsed.kind() === 'ipv4') {
    return parsed.range() !== 'unicast';
  }

  const ipv6 = parsed as ipaddr.IPv6;
  if (ipv6.isIPv4MappedAddress()) {
    return ipv6.toIPv4Address().range() !== 'unicast';
  }
  // Reject deprecated IPv4-compatible IPv6 (::/96, e.g. ::7f00:1 / ::127.0.0.1),
  // which ipaddr.js leaves as 'unicast' in hex form.
  if (ipv6.parts.slice(0, 6).every((part) => part === 0)) {
    return true;
  }

  return ipv6.range() !== 'unicast';
}

function isDisallowedHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase().replace(/\.$/, '');
  if (!lower) return true;
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower.endsWith('.arpa')
  ) {
    return true;
  }
  const stripped = lower.replace(/^\[|\]$/g, '');
  if (isIP(stripped) !== 0) {
    return isPrivateIpAddress(stripped);
  }
  // Reject single-label hostnames (e.g. Docker service names like "postgres", "server", "nginx")
  if (!lower.includes('.')) {
    return true;
  }
  return false;
}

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
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) {
    throw new Error('Product URL must be between 1 and 2048 characters');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Product URL must be a valid HTTP or HTTPS URL');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Product URL must use HTTP or HTTPS');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Product URL must not contain credentials');
  }
  if (parsed.port !== '' && parsed.port !== '80' && parsed.port !== '443') {
    throw new Error('Product URL must use standard HTTP/HTTPS ports (80 or 443)');
  }
  if (isDisallowedHostname(parsed.hostname)) {
    throw new Error('Product URL must point to a public internet host');
  }

  const store = detectStoreFromUrl(parsed);
  const externalId = extractExternalId(parsed, store);
  return {
    normalizedUrl: parsed.toString(),
    store,
    externalId,
  };
}

/**
 * Validates that a URL is HTTP/HTTPS, uses port 80/443, has a public hostname,
 * and resolves only to public IPs.
 */
export async function assertSafePublicUrl(
  rawUrl: string,
  lookupFn: DnsLookupFn = dnsLookup,
): Promise<URL> {
  const { normalizedUrl } = parseProductUrl(rawUrl);
  const parsed = new URL(normalizedUrl);
  const bareHost = parsed.hostname.replace(/^\[|\]$/g, '');

  if (isIP(bareHost) !== 0) {
    if (isPrivateIpAddress(bareHost)) {
      throw new Error('Product URL resolves to a private IP address');
    }
    return parsed;
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookupFn(bareHost, { all: true });
  } catch {
    throw new Error('Could not resolve product host');
  }

  if (records.length === 0) {
    throw new Error('Could not resolve product host');
  }

  for (const record of records) {
    if (isPrivateIpAddress(record.address)) {
      throw new Error('Product URL resolves to a private IP address');
    }
  }

  return parsed;
}

/**
 * Creates an undici Agent whose connect-time DNS lookup validates every
 * resolved address against `isPrivateIpAddress` and pins the validated public
 * IP directly to the socket, preventing DNS-rebinding TOCTOU attacks.
 */
export function createSsrfSafeDispatcher(lookupFn: DnsLookupFn = dnsLookup): Agent {
  return new Agent({
    connect: {
      lookup(hostname, options, callback) {
        const bareHost = hostname.trim().replace(/^\[|\]$/g, '');
        if (isDisallowedHostname(bareHost)) {
          callback(new Error('Product URL must point to a public internet host'), []);
          return;
        }
        if (isIP(bareHost) !== 0) {
          if (isPrivateIpAddress(bareHost)) {
            callback(new Error('Product URL resolves to a private IP address'), []);
            return;
          }
          const family = isIP(bareHost);
          if (options.all) {
            callback(null, [{ address: bareHost, family }]);
          } else {
            callback(null, bareHost, family);
          }
          return;
        }

        void lookupFn(bareHost, { all: true })
          .then((records) => {
            if (records.length === 0) {
              callback(new Error('Could not resolve product host'), []);
              return;
            }
            for (const record of records) {
              if (isPrivateIpAddress(record.address)) {
                callback(new Error('Product URL resolves to a private IP address'), []);
                return;
              }
            }
            const requestedFamily =
              typeof options.family === 'number' && (options.family === 4 || options.family === 6)
                ? options.family
                : 0;
            const matching =
              requestedFamily === 0
                ? records
                : records.filter((record) => record.family === requestedFamily);
            const selected = matching.length > 0 ? matching : records;
            if (options.all) {
              callback(null, selected as LookupAddress[]);
            } else {
              const first = selected[0]!;
              callback(null, first.address, first.family);
            }
          })
          .catch((error: unknown) => {
            callback(
              error instanceof Error ? error : new Error('Could not resolve product host'),
              [],
            );
          });
      },
    },
  });
}

let defaultSsrfDispatcher: Agent | null = null;

function getDefaultSsrfDispatcher(): Agent {
  if (!defaultSsrfDispatcher) {
    defaultSsrfDispatcher = createSsrfSafeDispatcher(dnsLookup);
  }
  return defaultSsrfDispatcher;
}

export interface SsrfSafeFetchOptions {
  fetchFn?: typeof fetch;
  dnsLookup?: DnsLookupFn;
  allowedDomains?: ReadonlySet<string>;
}

/**
 * Executes a single HTTP request (no automatic redirects) with SSRF protection.
 * - Live traffic (no custom `fetchFn`) uses an IP-pinned undici `Agent` so DNS
 *   is validated and bound once at socket-connect time (no DNS rebinding TOCTOU).
 * - Tests injecting a mock `fetchFn` still run `assertSafePublicUrl` + domain checks.
 */
export async function fetchWithSsrfProtection(
  rawUrl: string,
  init: RequestInit = {},
  options: SsrfSafeFetchOptions = {},
): Promise<{ url: URL; response: Response }> {
  const { normalizedUrl } = parseProductUrl(rawUrl);
  const parsed = new URL(normalizedUrl);

  if (options.allowedDomains && !matchesDomain(parsed.hostname, options.allowedDomains)) {
    throw new Error(`URL host "${parsed.hostname}" is not in the allowed domains list`);
  }

  if (options.fetchFn) {
    const safeUrl = await assertSafePublicUrl(parsed.toString(), options.dnsLookup);
    const response = await options.fetchFn(safeUrl.toString(), {
      ...init,
      redirect: 'manual',
    });
    return { url: safeUrl, response };
  }

  const customDispatcher = options.dnsLookup ? createSsrfSafeDispatcher(options.dnsLookup) : null;
  const dispatcher = customDispatcher ?? getDefaultSsrfDispatcher();

  try {
    const undiciInit: UndiciRequestInit = {
      method: init.method ?? 'GET',
      redirect: 'manual',
      dispatcher,
    };
    if (init.headers !== undefined) {
      undiciInit.headers = init.headers as NonNullable<UndiciRequestInit['headers']>;
    }
    if (init.signal !== undefined && init.signal !== null) {
      undiciInit.signal = init.signal;
    }
    const response = await undiciFetch(parsed.toString(), undiciInit);
    return { url: parsed, response: response as unknown as Response };
  } finally {
    if (customDispatcher) {
      void customDispatcher.close().catch(() => undefined);
    }
  }
}

/**
 * Reads a response body as UTF-8 text capped strictly at `maxBytes` bytes so
 * oversized or malicious upstream responses cannot exhaust memory.
 */
export async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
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
