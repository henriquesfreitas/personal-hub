/**
 * Guards DB-stored or externally supplied URLs before binding them to `<a href>`.
 * Permits only `http:` and `https:` schemes to prevent `javascript:`, `data:`, or `vbscript:` links.
 */
export function safeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : null;
  } catch {
    return null;
  }
}
