/**
 * Guardrail helpers ensuring destructive test endpoints and runners can only
 * target dedicated test databases (never the local dev or production DB).
 */

const SAFE_TEST_DB_PATTERN = /^(?:test|[A-Za-z_][A-Za-z0-9_-]{0,57}[_-](?:test|e2e))$/i;

/** Extracts the decoded PostgreSQL database name from a connection URL, or null if invalid. */
export function extractDatabaseName(databaseUrl: string | undefined): string | null {
  if (!databaseUrl) return null;
  try {
    const parsed = new URL(databaseUrl);
    if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
      return null;
    }
    const rawPath = parsed.pathname.replace(/^\/+/, '');
    if (!rawPath || rawPath.includes('/')) {
      return null;
    }
    const dbName = decodeURIComponent(rawPath);
    return dbName || null;
  } catch {
    return null;
  }
}

/**
 * Returns true only when `databaseUrl` is a PostgreSQL URL whose database name
 * is `test` or ends with `_test`, `-test`, `_e2e`, or `-e2e`.
 */
export function isSafeTestDatabaseUrl(databaseUrl: string | undefined): boolean {
  const dbName = extractDatabaseName(databaseUrl);
  return dbName !== null && SAFE_TEST_DB_PATTERN.test(dbName);
}
