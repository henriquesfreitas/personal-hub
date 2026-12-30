import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildMaintenanceDatabaseUrl,
  isSafeTestDbName,
  parseDotEnv,
  resolveTestDatabaseUrl,
} from './with-test-db.mjs';

test('parseDotEnv strips comments, blank lines, and matching quotes', () => {
  const parsed = parseDotEnv(`
    # comment
    DATABASE_URL="postgresql://finance:finance@localhost:5432/finance_manager"
    ADMIN_USERNAME='admin_finance'
    PORT=3000
  `);
  assert.equal(parsed.DATABASE_URL, 'postgresql://finance:finance@localhost:5432/finance_manager');
  assert.equal(parsed.ADMIN_USERNAME, 'admin_finance');
  assert.equal(parsed.PORT, '3000');
});

test('isSafeTestDbName accepts only dedicated test/e2e database identifiers', () => {
  assert.equal(isSafeTestDbName('finance_manager_test'), true);
  assert.equal(isSafeTestDbName('finance_manager_e2e'), true);
  assert.equal(isSafeTestDbName('finance-test'), true);
  assert.equal(isSafeTestDbName('test'), true);

  assert.equal(isSafeTestDbName('finance_manager'), false);
  assert.equal(isSafeTestDbName('finance_manager_prod'), false);
  assert.equal(isSafeTestDbName('postgres'), false);
  assert.equal(isSafeTestDbName('test"; DROP DATABASE finance_manager;--'), false);
  assert.equal(isSafeTestDbName(''), false);
});

test('resolveTestDatabaseUrl derives <db>_test from dev DATABASE_URL without touching dev DB', () => {
  const res = resolveTestDatabaseUrl({
    env: {},
    serverEnv: {
      DATABASE_URL: 'postgresql://finance:finance@localhost:5432/finance_manager?schema=public',
    },
  });

  assert.equal(res.dbName, 'finance_manager_test');
  assert.equal(
    res.testDatabaseUrl,
    'postgresql://finance:finance@localhost:5432/finance_manager_test?schema=public',
  );
  assert.equal(res.host, 'localhost');
  assert.equal(res.port, '5432');
});

test('resolveTestDatabaseUrl preserves CI test/e2e DATABASE_URL and respects TEST_DATABASE_URL', () => {
  const ciRes = resolveTestDatabaseUrl({
    env: {
      DATABASE_URL: 'postgresql://finance:pass@localhost:5432/finance_manager_e2e',
    },
    serverEnv: {
      DATABASE_URL: 'postgresql://finance:finance@localhost:5432/finance_manager',
    },
  });
  assert.equal(ciRes.dbName, 'finance_manager_e2e');

  const overrideRes = resolveTestDatabaseUrl({
    env: {
      TEST_DATABASE_URL: 'postgresql://finance:pass@127.0.0.1:5433/custom_test',
      DATABASE_URL: 'postgresql://finance:finance@localhost:5432/finance_manager',
    },
    serverEnv: {},
  });
  assert.equal(overrideRes.dbName, 'custom_test');
  assert.equal(overrideRes.host, '127.0.0.1');
  assert.equal(overrideRes.port, '5433');
});

test('resolveTestDatabaseUrl rejects unsafe TEST_DATABASE_URL pointing at a non-test DB', () => {
  assert.throws(
    () =>
      resolveTestDatabaseUrl({
        env: { TEST_DATABASE_URL: 'postgresql://finance:finance@localhost:5432/finance_manager' },
        serverEnv: {},
      }),
    /must end with "_test" or "_e2e"/,
  );
  assert.throws(
    () =>
      resolveTestDatabaseUrl({
        env: { TEST_DATABASE_URL: 'postgresql://finance:finance@localhost:5432/finance_manager_test/extra' },
        serverEnv: {},
      }),
    /Invalid PostgreSQL database name/,
  );
  assert.throws(
    () =>
      resolveTestDatabaseUrl({
        env: { TEST_DATABASE_URL: 'postgresql://finance:finance@localhost:5432/%E0%A4%A_test' },
        serverEnv: {},
      }),
    /valid PostgreSQL connection URL/,
  );
});

test('buildMaintenanceDatabaseUrl targets /postgres and removes schema query parameter', () => {
  const url = buildMaintenanceDatabaseUrl(
    'postgresql://finance:finance@localhost:5432/finance_manager_test?schema=public&sslmode=disable',
  );
  assert.equal(url, 'postgresql://finance:finance@localhost:5432/postgres?sslmode=disable');
});
