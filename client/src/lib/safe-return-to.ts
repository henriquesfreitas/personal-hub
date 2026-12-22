const LOGIN_PATH = '/login';
// eslint-disable-next-line no-control-regex
const ASCII_CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/**
 * Validates a `returnTo` query parameter to prevent open-redirect vulnerabilities.
 * Only permits same-origin relative paths without protocol-relative prefixes (`//`),
 * backslashes (`\`), ASCII control characters, or redirect loops back to `/login`.
 */
export function getSafeReturnTo(value: string | null, origin: string): string | null {
  if (!value) return null;
  if (!value.startsWith('/') || value.startsWith('//')) return null;
  if (value.includes('\\') || ASCII_CONTROL_CHARS.test(value)) return null;

  try {
    const target = new URL(value, origin);
    if (target.origin !== origin || target.pathname === LOGIN_PATH) return null;
    return `${target.pathname}${target.search}${target.hash}`;
  } catch {
    return null;
  }
}
