#!/usr/bin/env node
/**
 * Isolated PostgreSQL test database provisioner and runner.
 *
 * Ensures integration and Playwright E2E tests NEVER mutate or wipe the local
 * development database (`finance_manager`). On the same local PostgreSQL
 * container (`docker-compose.dev.yml`), this script:
 *   1. Resolves a dedicated test DB URL (e.g. `finance_manager_test`), refusing
 *      any target DB name that does not end with `_test`/`_e2e` (or `test`).
 *   2. Auto-creates the test database via `CREATE DATABASE` if it does not yet exist.
 *   3. Runs `prisma migrate deploy` (and `prisma generate` if client is missing).
 *   4. Optionally seeds the test DB (`--seed`) for E2E runs.
 *   5. Executes Vitest integration tests (`--vitest-integration`) or Playwright
 *      E2E (`--playwright`) with `DATABASE_URL` pinned to the isolated test DB.
 *
 * Usage:
 *   node scripts/with-test-db.mjs --prepare-only [--seed]
 *   node scripts/with-test-db.mjs --vitest-integration [vitest args...]
 *   node scripts/with-test-db.mjs --seed --playwright [playwright args...]
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, '..');
const SERVER_DIR = resolve(REPO_ROOT, 'server');
const CLIENT_DIR = resolve(REPO_ROOT, 'client');

const SAFE_PG_IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_-]{0,62}$/;
const SAFE_TEST_DB_NAME_RE = /^(?:test|[A-Za-z_][A-Za-z0-9_-]{0,57}[_-](?:test|e2e))$/i;

export const DEFAULT_E2E_SERVER_PORT = '3001';
export const DEFAULT_E2E_CLIENT_PORT = '5174';

/** Parses simple KEY=VALUE lines from an env file (ignoring comments and surrounding quotes). */
export function parseDotEnv(content) {
  const result = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    if (!key) continue;
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

export function loadServerEnv(repoRoot = REPO_ROOT) {
  const envPath = resolve(repoRoot, 'server', '.env');
  if (!existsSync(envPath)) return {};
  return parseDotEnv(readFileSync(envPath, 'utf8'));
}

export function isSafeTestDbName(dbName) {
  return (
    typeof dbName === 'string' &&
    SAFE_PG_IDENTIFIER_RE.test(dbName) &&
    SAFE_TEST_DB_NAME_RE.test(dbName)
  );
}

export function extractDbNameFromUrl(urlStr) {
  let parsed;
  let dbName;
  try {
    parsed = new URL(urlStr);
    if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
      throw new Error('DATABASE_URL must use the postgres:// or postgresql:// protocol.');
    }
    const rawPath = parsed.pathname.replace(/^\/+/, '');
    if (!rawPath || rawPath.includes('/')) {
      throw new Error(`Invalid PostgreSQL database name in URL: "${rawPath || '<empty>'}".`);
    }
    dbName = decodeURIComponent(rawPath);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('DATABASE_URL must use')) {
      throw error;
    }
    if (error instanceof Error && error.message.startsWith('Invalid PostgreSQL database name')) {
      throw error;
    }
    throw new Error('DATABASE_URL must be a valid PostgreSQL connection URL.');
  }
  if (!dbName || !SAFE_PG_IDENTIFIER_RE.test(dbName)) {
    throw new Error(`Invalid PostgreSQL database name in URL: "${dbName || '<empty>'}".`);
  }
  return { parsed, dbName };
}

/**
 * Resolves the isolated test database URL without ever returning a non-test DB.
 *
 * Precedence:
 *   1. `env.TEST_DATABASE_URL` or `serverEnv.TEST_DATABASE_URL` (must be a safe test DB name)
 *   2. `env.DATABASE_URL` if it already points to a safe test DB (e.g. CI jobs)
 *   3. Derive `<dbName>_test` from `env.DATABASE_URL` or `serverEnv.DATABASE_URL`
 */
export function resolveTestDatabaseUrl({ env = process.env, serverEnv = {} } = {}) {
  const explicitTestUrl = env['TEST_DATABASE_URL'] || serverEnv['TEST_DATABASE_URL'];
  if (explicitTestUrl) {
    const { parsed, dbName } = extractDbNameFromUrl(explicitTestUrl);
    if (!isSafeTestDbName(dbName)) {
      throw new Error(
        `Refusing to use TEST_DATABASE_URL database "${dbName}": test database names must end with "_test" or "_e2e" (or be "test").`,
      );
    }
    return {
      testDatabaseUrl: parsed.toString(),
      dbName,
      host: parsed.hostname,
      port: parsed.port || '5432',
    };
  }

  const processDbUrl = env['DATABASE_URL'];
  if (processDbUrl) {
    const { parsed, dbName } = extractDbNameFromUrl(processDbUrl);
    if (isSafeTestDbName(dbName)) {
      return {
        testDatabaseUrl: parsed.toString(),
        dbName,
        host: parsed.hostname,
        port: parsed.port || '5432',
      };
    }
  }

  const baseUrl = processDbUrl || serverEnv['DATABASE_URL'];
  if (!baseUrl) {
    throw new Error(
      'DATABASE_URL is not configured. Copy .env.example to server/.env or set TEST_DATABASE_URL.',
    );
  }

  const { parsed, dbName: devDbName } = extractDbNameFromUrl(baseUrl);
  const testDbName = isSafeTestDbName(devDbName) ? devDbName : `${devDbName}_test`;
  if (!isSafeTestDbName(testDbName)) {
    throw new Error(`Derived test database name "${testDbName}" is not a valid PostgreSQL identifier.`);
  }

  parsed.pathname = `/${testDbName}`;
  return {
    testDatabaseUrl: parsed.toString(),
    dbName: testDbName,
    host: parsed.hostname,
    port: parsed.port || '5432',
  };
}

/** Builds a maintenance connection URL pointing at the `postgres` DB on the same server. */
export function buildMaintenanceDatabaseUrl(testDatabaseUrl) {
  const parsed = new URL(testDatabaseUrl);
  parsed.pathname = '/postgres';
  parsed.searchParams.delete('schema');
  return parsed.toString();
}

function loadPgFromServer() {
  const serverRequire = createRequire(resolve(SERVER_DIR, 'package.json'));
  return serverRequire('pg');
}

function isConnectionRefusedError(error) {
  if (!error || typeof error !== 'object') return false;
  const code = 'code' in error ? String(error.code) : '';
  if (code === 'ECONNREFUSED' || code === 'ETIMEDOUT' || code === 'ENOTFOUND') return true;
  if (Array.isArray(error.errors)) {
    return error.errors.some((inner) => isConnectionRefusedError(inner));
  }
  return false;
}

/** Ensures the isolated test database exists on PostgreSQL, creating it on demand. */
export async function ensureTestDatabaseExists({ testDatabaseUrl, dbName, host, port }) {
  if (!isSafeTestDbName(dbName)) {
    throw new Error(`Refusing to touch non-test database "${dbName}".`);
  }

  const { Client } = loadPgFromServer();
  const directClient = new Client({
    connectionString: testDatabaseUrl,
    connectionTimeoutMillis: 5_000,
  });

  try {
    await directClient.connect();
    await directClient.query('SELECT 1');
    return { created: false };
  } catch (error) {
    const pgCode = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
    if (pgCode !== '3D000') {
      if (isConnectionRefusedError(error)) {
        throw new Error(
          `[test-db] Could not connect to PostgreSQL at ${host}:${port}. Start local Postgres first: docker compose -f docker-compose.dev.yml up -d`,
        );
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`[test-db] Failed to connect to test database "${dbName}": ${message}`);
    }
  } finally {
    await directClient.end().catch(() => {});
  }

  // PostgreSQL error 3D000 (invalid_catalog_name): create the isolated test database.
  const maintenanceClient = new Client({
    connectionString: buildMaintenanceDatabaseUrl(testDatabaseUrl),
    connectionTimeoutMillis: 5_000,
  });

  try {
    await maintenanceClient.connect();
    const existsRes = await maintenanceClient.query(
      'SELECT 1 FROM pg_database WHERE datname = $1',
      [dbName],
    );
    if (existsRes.rowCount === 0) {
      console.log(`[test-db] Creating isolated test database "${dbName}" on ${host}:${port}...`);
      // Safe: dbName is strictly validated against SAFE_PG_IDENTIFIER_RE & SAFE_TEST_DB_NAME_RE.
      await maintenanceClient.query(`CREATE DATABASE "${dbName}"`);
      return { created: true };
    }
    return { created: false };
  } catch (error) {
    if (isConnectionRefusedError(error)) {
      throw new Error(
        `[test-db] Could not connect to PostgreSQL at ${host}:${port}. Start local Postgres first: docker compose -f docker-compose.dev.yml up -d`,
      );
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`[test-db] Failed to create test database "${dbName}": ${message}`);
  } finally {
    await maintenanceClient.end().catch(() => {});
  }
}

function resolvePackageBin(workspaceDir, packageName, binKey) {
  const pkgPath = resolve(workspaceDir, 'node_modules', ...packageName.split('/'), 'package.json');
  if (!existsSync(pkgPath)) {
    throw new Error(
      `[test-db] Missing dependency "${packageName}" in ${workspaceDir}. Run npm install first.`,
    );
  }
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  const relBin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.[binKey];
  if (!relBin) {
    throw new Error(`[test-db] Could not locate "${binKey}" binary in ${pkgPath}.`);
  }
  return resolve(dirname(pkgPath), relBin);
}

function runNodeScript(scriptPath, args, { cwd, env }) {
  const result = spawnSync(process.execPath, [scriptPath, ...args], {
    cwd,
    env,
    stdio: 'inherit',
  });
  if (result.error) {
    throw result.error;
  }
  return result.status ?? 1;
}

function prepareChildEnv({ baseServerEnv, testDatabaseUrl, seedForE2e }) {
  const merged = {
    ...baseServerEnv,
    ...process.env,
    NODE_ENV: 'test',
    DATABASE_URL: testDatabaseUrl,
  };

  if (seedForE2e) {
    // E2E tests exercise ADMIN, BUDGET, CONCURSOS, PROMOTIONS, and amanda (BILLS_CONTROL).
    // seedAdmin grants full permissions specifically to `admin_finance`.
    const adminUsername = process.env['E2E_ADMIN_USERNAME'] || 'admin_finance';
    const adminPassword =
      process.env['E2E_ADMIN_PASSWORD'] ||
      process.env['ADMIN_PASSWORD'] ||
      baseServerEnv['ADMIN_PASSWORD'] ||
      'TestAdminPassword123!';
    const amandaPassword =
      process.env['E2E_AMANDA_PASSWORD'] ||
      process.env['AMANDA_PASSWORD'] ||
      baseServerEnv['AMANDA_PASSWORD'] ||
      'TestAmandaPassword123!';

    const serverPort = process.env['E2E_SERVER_PORT'] || DEFAULT_E2E_SERVER_PORT;
    const clientPort = process.env['E2E_CLIENT_PORT'] || DEFAULT_E2E_CLIENT_PORT;
    const apiBaseUrl = process.env['E2E_API_BASE_URL'] || `http://localhost:${serverPort}`;
    const clientOrigin = process.env['E2E_CLIENT_ORIGIN'] || `http://localhost:${clientPort}`;

    merged['ADMIN_USERNAME'] = adminUsername;
    merged['ADMIN_PASSWORD'] = adminPassword;
    merged['AMANDA_PASSWORD'] = amandaPassword;
    merged['E2E_ADMIN_USERNAME'] = adminUsername;
    merged['E2E_ADMIN_PASSWORD'] = adminPassword;
    merged['E2E_AMANDA_PASSWORD'] = amandaPassword;
    merged['E2E_SERVER_PORT'] = serverPort;
    merged['E2E_CLIENT_PORT'] = clientPort;
    merged['E2E_API_BASE_URL'] = apiBaseUrl;
    merged['E2E_CLIENT_ORIGIN'] = clientOrigin;
    merged['CORS_ORIGIN'] = clientOrigin;
  }

  return merged;
}

function parseArgs(argv) {
  let mode = null;
  let seed = false;
  const passthrough = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (mode !== null) {
      passthrough.push(arg);
      continue;
    }
    if (arg === '--seed') {
      seed = true;
    } else if (arg === '--prepare-only') {
      mode = 'prepare-only';
    } else if (arg === '--vitest-integration') {
      mode = 'vitest-integration';
    } else if (arg === '--playwright') {
      mode = 'playwright';
    } else if (arg === '--') {
      continue;
    } else {
      passthrough.push(arg);
    }
  }

  return { mode: mode ?? 'prepare-only', seed, passthrough };
}

async function main() {
  const { mode, seed, passthrough } = parseArgs(process.argv.slice(2));
  const serverEnv = loadServerEnv(REPO_ROOT);
  const resolved = resolveTestDatabaseUrl({ env: process.env, serverEnv });

  await ensureTestDatabaseExists(resolved);
  console.log(`[test-db] Using isolated test database "${resolved.dbName}" on ${resolved.host}:${resolved.port}.`);

  const childEnv = prepareChildEnv({
    baseServerEnv: serverEnv,
    testDatabaseUrl: resolved.testDatabaseUrl,
    seedForE2e: seed || mode === 'playwright',
  });

  const prismaBin = resolvePackageBin(SERVER_DIR, 'prisma', 'prisma');
  const generatedClientPath = resolve(SERVER_DIR, 'src', 'generated', 'prisma', 'client.ts');
  if (!existsSync(generatedClientPath)) {
    const genStatus = runNodeScript(prismaBin, ['generate'], { cwd: SERVER_DIR, env: childEnv });
    if (genStatus !== 0) {
      process.exitCode = genStatus;
      return;
    }
  }

  const migrateStatus = runNodeScript(prismaBin, ['migrate', 'deploy'], {
    cwd: SERVER_DIR,
    env: childEnv,
  });
  if (migrateStatus !== 0) {
    process.exitCode = migrateStatus;
    return;
  }

  if (seed || mode === 'playwright') {
    const tsxBin = resolvePackageBin(SERVER_DIR, 'tsx', 'tsx');
    const seedStatus = runNodeScript(tsxBin, ['prisma/seed.ts'], {
      cwd: SERVER_DIR,
      env: childEnv,
    });
    if (seedStatus !== 0) {
      process.exitCode = seedStatus;
      return;
    }
  }

  if (mode === 'prepare-only') {
    return;
  }

  if (mode === 'vitest-integration') {
    const vitestBin = resolvePackageBin(SERVER_DIR, 'vitest', 'vitest');
    const defaultTargets = [
      'src/__tests__/auth-integration.test.ts',
      'src/__tests__/portfolio-integration.test.ts',
    ];
    const hasExplicitTarget = passthrough.some(
      (arg) => !arg.startsWith('-') && (/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(arg) || arg.includes('/')),
    );
    const vitestArgs = hasExplicitTarget
      ? ['run', ...passthrough]
      : ['run', ...defaultTargets, ...passthrough];
    process.exitCode = runNodeScript(vitestBin, vitestArgs, { cwd: SERVER_DIR, env: childEnv });
    return;
  }

  if (mode === 'playwright') {
    const playwrightBin = resolvePackageBin(CLIENT_DIR, '@playwright/test', 'playwright');
    process.exitCode = runNodeScript(playwrightBin, ['test', ...passthrough], {
      cwd: CLIENT_DIR,
      env: childEnv,
    });
  }
}

const isDirectExecution =
  process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(__filename);

if (isDirectExecution) {
  main().catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    process.exitCode = 1;
  });
}
