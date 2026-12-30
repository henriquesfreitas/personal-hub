import { describe, expect, it } from 'vitest';
import { extractDatabaseName, isSafeTestDatabaseUrl } from '../lib/test-db-guard.js';

describe('test-db-guard', () => {
  it('extracts PostgreSQL database names and rejects invalid URLs', () => {
    expect(extractDatabaseName('postgresql://finance:pass@localhost:5432/finance_manager_test')).toBe(
      'finance_manager_test',
    );
    expect(extractDatabaseName('postgres://finance:pass@localhost:5432/finance_manager?schema=public')).toBe(
      'finance_manager',
    );
    expect(extractDatabaseName('http://localhost:5432/finance_manager_test')).toBeNull();
    expect(extractDatabaseName('postgresql://finance:pass@localhost:5432/finance_manager_test/extra')).toBeNull();
    expect(extractDatabaseName('postgresql://finance:pass@localhost:5432/%E0%A4%A_test')).toBeNull();
    expect(extractDatabaseName('not-a-url')).toBeNull();
    expect(extractDatabaseName(undefined)).toBeNull();
  });

  it('allows only dedicated test or e2e database names', () => {
    expect(isSafeTestDatabaseUrl('postgresql://finance:pass@localhost:5432/finance_manager_test')).toBe(true);
    expect(isSafeTestDatabaseUrl('postgresql://finance:pass@localhost:5432/finance_manager_e2e')).toBe(true);
    expect(isSafeTestDatabaseUrl('postgresql://test:test@localhost:5432/test')).toBe(true);

    expect(isSafeTestDatabaseUrl('postgresql://finance:pass@localhost:5432/finance_manager')).toBe(false);
    expect(isSafeTestDatabaseUrl('postgresql://finance:pass@localhost:5432/postgres')).toBe(false);
    expect(isSafeTestDatabaseUrl(undefined)).toBe(false);
  });
});
