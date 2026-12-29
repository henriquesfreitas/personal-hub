/**
 * Shared HTTP client and session-expiry hook for all API client modules.
 *
 * BASE_URL is read from the Vite env variable at build time.
 * Production builds default to '' (same-origin relative URLs behind Nginx) so
 * prebuilt client Docker images are domain-agnostic. Development and tests fall
 * back to localhost:3000 so local runs work without a .env file.
 */
const envBaseUrl = import.meta.env.VITE_API_BASE_URL as string | undefined;
export const BASE_URL =
  envBaseUrl !== undefined ? envBaseUrl : import.meta.env.PROD ? '' : 'http://localhost:3000';

export interface RequestOptions extends RequestInit {
  /** Skip the global 401 session-expiry callback (used by login/logout/me probes). */
  skipAuthHandler?: boolean;
}

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

type UnauthorizedHandler = () => void;

let unauthorizedHandler: UnauthorizedHandler | null = null;

/**
 * Registers (or clears) a global handler invoked when an authenticated API
 * request responds with HTTP 401.
 */
export function setUnauthorizedHandler(handler: UnauthorizedHandler | null): void {
  unauthorizedHandler = handler;
}

function normalizeHeaders(headers?: HeadersInit): Record<string, string> {
  if (!headers) return {};
  if (headers instanceof Headers) {
    const record: Record<string, string> = {};
    headers.forEach((value, key) => {
      record[key] = value;
    });
    return record;
  }
  if (Array.isArray(headers)) {
    const record: Record<string, string> = {};
    for (const [key, value] of headers) {
      record[key] = value;
    }
    return record;
  }
  return { ...headers };
}

/**
 * Thin fetch wrapper used by every API client module:
 * - Always sends `credentials: 'include'` for httpOnly session cookies
 * - Attaches `Content-Type: application/json` while keeping caller headers
 * - Throws `ApiError` with the server's `error` message (or `HTTP <status>`)
 * - Fires the global 401 session-expiry handler unless `skipAuthHandler` is set
 * - Returns `undefined` for 204 No Content responses
 */
export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { skipAuthHandler = false, headers: rawHeaders, ...init } = options;
  const callerHeaders = normalizeHeaders(rawHeaders);
  const hasContentType = Object.keys(callerHeaders).some(
    (key) => key.toLowerCase() === 'content-type',
  );
  const headers: Record<string, string> = hasContentType
    ? callerHeaders
    : { 'Content-Type': 'application/json', ...callerHeaders };

  const res = await fetch(`${BASE_URL}${path}`, {
    ...init,
    credentials: 'include',
    headers,
  });

  if (!res.ok) {
    if (res.status === 401 && !skipAuthHandler && unauthorizedHandler) {
      unauthorizedHandler();
    }

    const body: unknown = await res.json().catch(() => ({ error: res.statusText }));
    const message =
      typeof body === 'object' &&
      body !== null &&
      'error' in body &&
      typeof (body as { error?: unknown }).error === 'string'
        ? (body as { error: string }).error
        : `HTTP ${String(res.status)}`;
    throw new ApiError(message, res.status);
  }

  // 204 No Content — nothing to parse
  if (res.status === 204) return undefined as unknown as T;

  return res.json() as Promise<T>;
}
