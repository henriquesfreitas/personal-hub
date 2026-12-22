import React from 'react';
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { LanguageProvider, useLanguage } from '@/contexts/language-context';
import { usePollingJobRuns } from '@/hooks/usePollingJobRuns';
import {
  formatCurrency,
  formatDateOnly,
  formatDuration,
  formatNullableCurrency,
  formatPercent,
  formatSignedCurrency,
} from '@/lib/format';
import { safeHttpUrl } from '@/lib/safe-url';
import { APP_ROUTES, canAccessPath, getDefaultPathForPermissions } from '@/routes/manifest';
import { ApiError, request, setUnauthorizedHandler } from '@/services/api-client';

afterEach(() => {
  cleanup();
  setUnauthorizedHandler(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe('safeHttpUrl', () => {
  it('allows only http and https URLs', () => {
    expect(safeHttpUrl('https://example.com/item?a=1')).toBe('https://example.com/item?a=1');
    expect(safeHttpUrl('http://example.com/path')).toBe('http://example.com/path');
    expect(safeHttpUrl('javascript:alert(1)')).toBeNull();
    expect(safeHttpUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(safeHttpUrl('vbscript:msgbox(1)')).toBeNull();
    expect(safeHttpUrl('/relative/path')).toBeNull();
    expect(safeHttpUrl('')).toBeNull();
    expect(safeHttpUrl(null)).toBeNull();
  });
});

describe('shared format helpers', () => {
  it('formats currency, percents, dates, and durations consistently', () => {
    expect(formatCurrency(1234.5, 'pt')).toMatch(/1\.234,50/);
    expect(formatCurrency(1234.5, 'en')).toMatch(/1,234\.50/);
    expect(formatNullableCurrency(null, 'pt')).toBe('—');
    expect(formatNullableCurrency(null, 'pt', 'N/A')).toBe('N/A');
    expect(formatSignedCurrency(10, 'en')).toMatch(/^\+/);
    expect(formatSignedCurrency(-10, 'en')).toMatch(/^−/);
    expect(formatPercent(2.5)).toBe('+2.50%');
    expect(formatPercent(-1.2)).toBe('-1.20%');
    expect(formatDateOnly('2026-12-21', 'pt')).toBe('21/12/2026');
    expect(formatDuration(420)).toBe('420ms');
    expect(formatDuration(1500)).toBe('1.5s');
  });
});

describe('api-client global 401 handler', () => {
  it('fires onUnauthorized on authenticated 401 responses and skips when skipAuthHandler is true', async () => {
    const onUnauthorized = vi.fn();
    setUnauthorizedHandler(onUnauthorized);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() =>
        Promise.resolve({
          ok: false,
          status: 401,
          statusText: 'Unauthorized',
          json: () => Promise.resolve({ error: 'Session expired' }),
        }),
      ),
    );

    await expect(request('/api/auth/me', { skipAuthHandler: true })).rejects.toThrow(ApiError);
    expect(onUnauthorized).not.toHaveBeenCalled();

    await expect(request('/api/investments')).rejects.toMatchObject({
      name: 'ApiError',
      status: 401,
      message: 'Session expired',
    });
    expect(onUnauthorized).toHaveBeenCalledOnce();
  });
});

describe('routes manifest', () => {
  it('declares all 7 modules and resolves fallback paths including Streaming for ADMIN', () => {
    expect(APP_ROUTES.map((route) => route.path)).toEqual([
      '/',
      '/bills-control',
      '/budgets',
      '/concursos',
      '/promotions',
      '/news',
      '/streaming',
    ]);
    expect(getDefaultPathForPermissions(['ADMIN'])).toBe('/news');
    expect(canAccessPath('/streaming', ['ADMIN'])).toBe(true);
    expect(canAccessPath('/streaming', ['INVESTMENTS'])).toBe(false);
    expect(getDefaultPathForPermissions([])).toBe('/login');
  });
});

describe('LanguageContext', () => {
  it('shares language state and persists only under the canonical key', () => {
    function Probe(): React.JSX.Element {
      const { language, setLanguage } = useLanguage();
      return (
        <button type="button" onClick={() => setLanguage(language === 'en' ? 'pt' : 'en')}>
          {language}
        </button>
      );
    }

    render(
      <LanguageProvider>
        <Probe />
      </LanguageProvider>,
    );

    const btn = screen.getByRole('button', { name: 'en' });
    act(() => {
      btn.click();
    });
    expect(screen.getByRole('button', { name: 'pt' })).toBeInTheDocument();
    expect(window.localStorage.getItem('finance-manager:language')).toBe('pt');
    expect(window.localStorage.length).toBe(1);
  });
});

describe('ErrorBoundary', () => {
  it('catches render errors and renders a recoverable fallback UI', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let shouldThrow = true;

    function Bomb(): React.JSX.Element {
      if (shouldThrow) throw new Error('boom');
      return <div>Recovered</div>;
    }

    render(
      <ErrorBoundary>
        <Bomb />
      </ErrorBoundary>,
    );

    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByText('Something went wrong')).toBeInTheDocument();

    shouldThrow = false;
    act(() => {
      screen.getByRole('button', { name: 'Try again' }).click();
    });
    expect(screen.getByText('Recovered')).toBeInTheDocument();
  });
});

describe('usePollingJobRuns', () => {
  it('invalidates related queries and notifies when a RUNNING job completes', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    const onRunCompleted = vi.fn();
    let callCount = 0;

    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );

    const { result } = renderHook(
      () =>
        usePollingJobRuns({
          queryKey: ['test-jobs', 'runs'],
          invalidateKey: ['test-jobs'],
          pollIntervalMs: 10,
          onRunCompleted,
          queryFn: () => {
            callCount += 1;
            return Promise.resolve({
              runs: [{ id: 'run-1', status: callCount === 1 ? 'RUNNING' : 'SUCCESS' }],
            });
          },
        }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.data?.runs[0]?.status).toBe('SUCCESS'));
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['test-jobs'] });
    expect(onRunCompleted).toHaveBeenCalledWith('SUCCESS');
  });
});
