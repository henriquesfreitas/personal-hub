import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';
import { Agent, fetch as undiciFetch, type RequestInit as UndiciRequestInit } from 'undici';

export type DnsLookupFn = (
  hostname: string,
  options: { all: true },
) => Promise<Array<{ address: string; family: number }>>;

export interface SsrfSafeFetchOptions {
  fetchFn?: typeof fetch;
  dnsLookup?: DnsLookupFn;
  allowedDomains?: ReadonlySet<string>;
  label?: string;
}

export interface SsrfSafeRedirectOptions extends SsrfSafeFetchOptions {
  maxRedirects?: number;
  validateUrl?: (rawUrl: string) => URL;
  onHop?: (safeUrl: URL, response: Response) => void;
  missingLocationMessage?: (status: number) => string;
  tooManyRedirectsMessage?: string;
  noResponseMessage?: string;
}

const DEFAULT_MAX_URL_LENGTH = 2048;
const DEFAULT_MAX_REDIRECTS = 5;
const DEFAULT_MAX_ERROR_LENGTH = 500;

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

export function isDisallowedHostname(hostname: string): boolean {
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
  // Reject single-label hostnames (e.g. Docker service names like "postgres", "server", "nginx").
  if (!lower.includes('.')) {
    return true;
  }
  return false;
}

/**
 * Validates that a URL is HTTP/HTTPS, uses standard port 80/443, has no embedded
 * credentials, and points to a public internet hostname.
 */
export function parsePublicHttpUrl(
  rawUrl: string,
  options: { maxLength?: number; label?: string } = {},
): URL {
  const maxLength = options.maxLength ?? DEFAULT_MAX_URL_LENGTH;
  const label = options.label ?? 'URL';
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > maxLength) {
    throw new Error(`${label} must be between 1 and ${String(maxLength)} characters`);
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`${label} must be a valid HTTP or HTTPS URL`);
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`${label} must use HTTP or HTTPS`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`${label} must not contain credentials`);
  }
  if (parsed.port !== '' && parsed.port !== '80' && parsed.port !== '443') {
    throw new Error(`${label} must use standard HTTP/HTTPS ports (80 or 443)`);
  }
  if (isDisallowedHostname(parsed.hostname)) {
    throw new Error(`${label} must point to a public internet host`);
  }

  return parsed;
}

/**
 * Validates that a URL is HTTP/HTTPS, uses port 80/443, has a public hostname,
 * and resolves exclusively to global unicast public IPs.
 */
export async function assertSafePublicUrl(
  rawUrl: string,
  lookupFn: DnsLookupFn = dnsLookup,
  options: { maxLength?: number; label?: string } = {},
): Promise<URL> {
  const parsed = parsePublicHttpUrl(rawUrl, options);
  const label = options.label ?? 'URL';
  const bareHost = parsed.hostname.replace(/^\[|\]$/g, '');

  if (isIP(bareHost) !== 0) {
    if (isPrivateIpAddress(bareHost)) {
      throw new Error(`${label} resolves to a private IP address`);
    }
    return parsed;
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookupFn(bareHost, { all: true });
  } catch {
    throw new Error(`Could not resolve host for ${label}`);
  }

  if (records.length === 0) {
    throw new Error(`Could not resolve host for ${label}`);
  }

  for (const record of records) {
    if (isPrivateIpAddress(record.address)) {
      throw new Error(`${label} resolves to a private IP address`);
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
          callback(new Error('URL must point to a public internet host'), []);
          return;
        }
        if (isIP(bareHost) !== 0) {
          if (isPrivateIpAddress(bareHost)) {
            callback(new Error('URL resolves to a private IP address'), []);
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
              callback(new Error('Could not resolve host'), []);
              return;
            }
            for (const record of records) {
              if (isPrivateIpAddress(record.address)) {
                callback(new Error('URL resolves to a private IP address'), []);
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
              callback(null, selected);
            } else {
              const first = selected[0];
              if (!first) {
                callback(new Error('Could not resolve host'), []);
                return;
              }
              callback(null, first.address, first.family);
            }
          })
          .catch((error: unknown) => {
            callback(
              error instanceof Error ? error : new Error('Could not resolve host'),
              [],
            );
          });
      },
    },
  });
}

let defaultSsrfDispatcher: Agent | null = null;

function getDefaultSsrfDispatcher(): Agent {
  defaultSsrfDispatcher ??= createSsrfSafeDispatcher(dnsLookup);
  return defaultSsrfDispatcher;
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
  const label = options.label ?? 'URL';
  const parsed = parsePublicHttpUrl(rawUrl, { label });

  if (options.allowedDomains && !matchesDomain(parsed.hostname, options.allowedDomains)) {
    throw new Error(`URL host "${parsed.hostname}" is not in the allowed domains list`);
  }

  if (options.fetchFn) {
    const safeUrl = await assertSafePublicUrl(parsed.toString(), options.dnsLookup, {
      label,
    });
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
      undiciInit.headers = init.headers;
    }
    if (init.signal !== undefined && init.signal !== null) {
      undiciInit.signal = init.signal;
    }
    const response = await undiciFetch(parsed.toString(), undiciInit);
    return { url: parsed, response };
  } finally {
    if (customDispatcher) {
      void customDispatcher.close().catch(() => undefined);
    }
  }
}

/**
 * Executes an HTTP request following up to `maxRedirects` manual redirect hops,
 * enforcing SSRF protection (and optional domain/URL validation) on every hop and
 * cancelling 3xx response bodies promptly to release sockets.
 */
export async function fetchWithSsrfRedirects(
  rawUrl: string,
  init: RequestInit = {},
  options: SsrfSafeRedirectOptions = {},
): Promise<{ url: URL; response: Response }> {
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const label = options.label ?? 'URL';
  const validateUrl = options.validateUrl;
  let currentUrl = validateUrl ? validateUrl(rawUrl).toString() : rawUrl;

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const { url: safeUrl, response } = await fetchWithSsrfProtection(currentUrl, init, {
      label,
      ...(options.allowedDomains ? { allowedDomains: options.allowedDomains } : {}),
      ...(options.fetchFn ? { fetchFn: options.fetchFn } : {}),
      ...(options.dnsLookup ? { dnsLookup: options.dnsLookup } : {}),
    });

    options.onHop?.(safeUrl, response);

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      await response.body?.cancel().catch(() => undefined);
      if (!location) {
        throw new Error(
          options.missingLocationMessage
            ? options.missingLocationMessage(response.status)
            : `Redirect response (HTTP ${String(response.status)}) had no Location header`,
        );
      }
      if (hop === maxRedirects) {
        throw new Error(
          options.tooManyRedirectsMessage ??
            `Too many redirects while fetching ${label.toLowerCase()}`,
        );
      }
      const nextRaw = new URL(location, safeUrl).toString();
      currentUrl = validateUrl ? validateUrl(nextRaw).toString() : nextRaw;
      continue;
    }

    return { url: safeUrl, response };
  }

  throw new Error(
    options.noResponseMessage ?? `No HTTP response received for ${label.toLowerCase()}`,
  );
}

/**
 * Reads a response body as raw bytes capped strictly at `maxBytes` bytes.
 * Throws if `maxBytes` is exceeded when `throwOnOverflow` is true (useful for ZIP downloads).
 */
export async function readBoundedBuffer(
  response: Response,
  maxBytes: number,
  options: { throwOnOverflow?: boolean } = {},
): Promise<Buffer> {
  const contentLengthHeader = response.headers.get('content-length');
  if (options.throwOnOverflow && contentLengthHeader) {
    const declaredLength = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      throw new Error(
        `Response body (${String(declaredLength)} bytes) exceeds maximum allowed size (${String(maxBytes)} bytes)`,
      );
    }
  }

  if (!response.body) {
    const arrayBuf = await response.arrayBuffer();
    if (options.throwOnOverflow && arrayBuf.byteLength > maxBytes) {
      throw new Error(
        `Response body (${String(arrayBuf.byteLength)} bytes) exceeds maximum allowed size (${String(maxBytes)} bytes)`,
      );
    }
    return Buffer.from(arrayBuf.byteLength > maxBytes ? arrayBuf.slice(0, maxBytes) : arrayBuf);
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
      if (options.throwOnOverflow && value.byteLength > remaining) {
        throw new Error(
          `Response body exceeds maximum allowed size (${String(maxBytes)} bytes)`,
        );
      }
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

  const combined = Buffer.allocUnsafe(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

/**
 * Reads a response body as UTF-8 text capped strictly at `maxBytes` bytes so
 * oversized or malicious upstream responses cannot exhaust memory.
 */
export async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const buffer = await readBoundedBuffer(response, maxBytes);
  return new TextDecoder('utf-8', { fatal: false }).decode(buffer);
}

/**
 * Reads and parses a JSON response body capped strictly at `maxBytes` bytes.
 */
export async function readBoundedJson<T = unknown>(
  response: Response,
  maxBytes: number,
): Promise<T> {
  const text = await readBoundedText(response, maxBytes);
  return JSON.parse(text) as T;
}

/** Redacts secret strings and query parameters from error messages before logging or storing. */
export function sanitizeErrorMessage(
  raw: string,
  secrets: ReadonlyArray<string | undefined> = [],
  maxLength = DEFAULT_MAX_ERROR_LENGTH,
): string {
  let clean = raw;
  for (const secret of secrets) {
    if (secret && secret.length > 0) {
      clean = clean.replaceAll(secret, '[redacted]');
    }
  }
  clean = clean.replace(/(api[_-]?key|token)\s*=\s*[^&\s]+/gi, '$1=[redacted]');
  return clean.trim().slice(0, maxLength) || 'Unexpected fetch error';
}
