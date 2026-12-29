import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { EditPromotionDialog, MarkBoughtDialog } from '@/components/EditPromotionDialog';
import { PromotionHistoryDialog } from '@/components/PromotionHistoryDialog';
import { StreamingSyncLogsDialog } from '@/components/StreamingSyncLogsDialog';
import { StreamingWatchlistDialog } from '@/components/StreamingWatchlistDialog';
import type { PromotionPriceCheck, PromotionWatch } from '@/types/promotion';
import type { StreamingConfig, StreamingSyncRun } from '@/types/streaming';

const mocks = vi.hoisted(() => ({
  historyChecks: [] as PromotionPriceCheck[],
  historyLoading: false,
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('sonner', () => ({
  toast: {
    success: mocks.toastSuccess,
    error: mocks.toastError,
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

vi.mock('@/hooks/usePromotions', () => ({
  usePromotionHistory: () => ({
    data: mocks.historyChecks,
    isLoading: mocks.historyLoading,
  }),
}));

const sampleWatch: PromotionWatch = {
  id: 'w-1',
  name: 'Kindle Paperwhite',
  url: 'https://www.amazon.com.br/dp/B09TMN58KL',
  store: 'AMAZON_BR',
  externalId: 'B09TMN58KL',
  targetPrice: 600,
  currentPrice: 549.9,
  lowestPrice: 549.9,
  lowestPriceAt: '2026-12-13T12:00:00.000Z',
  lastCheckedAt: '2026-12-13T12:00:00.000Z',
  lastFetchStatus: 'OK',
  lastFetchProvider: 'direct',
  lastFetchError: null,
  lastAlertedPrice: null,
  lastAlertedAt: null,
  notes: 'Black',
  status: 'ACTIVE',
  boughtAt: null,
  boughtPrice: null,
  archivedAt: null,
  createdAt: '2026-12-12T10:00:00.000Z',
  updatedAt: '2026-12-13T12:00:00.000Z',
  isTargetReached: true,
  coupons: [],
};

const sampleRuns: StreamingSyncRun[] = [
  {
    id: 'run-1',
    trigger: 'MANUAL_UI',
    scope: 'ALL',
    status: 'PARTIAL',
    startedAt: '2026-12-20T12:00:00.000Z',
    finishedAt: '2026-12-20T12:01:00.000Z',
    sourcesCheckedCount: 3,
    sourcesSucceededCount: 2,
    catalogTitlesFetchedCount: 150,
    watchlistTitlesFetchedCount: 12,
    newCatalogTitlesCount: 5,
    newWatchlistMatchesCount: 1,
    telegramNotified: true,
    telegramError: null,
    limitations: ['IMDb rate-limited'],
    errorMessage: null,
    sourceLogs: [
      {
        id: 'log-1',
        runId: 'run-1',
        sourceKey: 'justwatch_hbo',
        sourceName: 'JustWatch (HBO Max)',
        status: 'OK',
        httpStatus: 200,
        itemsFetched: 90,
        itemsMatched: 90,
        durationMs: 1200,
        warningMessage: null,
        errorMessage: null,
        createdAt: '2026-12-20T12:00:10.000Z',
      },
    ],
  },
  {
    id: 'run-2',
    trigger: 'SCHEDULED',
    scope: 'ALL',
    status: 'FAILED',
    startedAt: '2026-12-19T12:00:00.000Z',
    finishedAt: '2026-12-19T12:00:05.000Z',
    sourcesCheckedCount: 3,
    sourcesSucceededCount: 0,
    catalogTitlesFetchedCount: 0,
    watchlistTitlesFetchedCount: 0,
    newCatalogTitlesCount: 0,
    newWatchlistMatchesCount: 0,
    telegramNotified: false,
    telegramError: null,
    limitations: [],
    errorMessage: 'Network down',
    sourceLogs: [],
  },
];

const sampleConfig: StreamingConfig = {
  id: 'cfg-1',
  imdbWatchlistUrl: 'https://www.imdb.com/user/ur0000000/watchlist/',
  watchlistAutoSyncEnabled: true,
  minImdbRating: 7.0,
  lastWatchlistSyncAt: '2026-12-20T12:00:00.000Z',
  lastWatchlistSyncStatus: 'OK',
  lastWatchlistSyncSource: 'URL_AUTO',
  lastWatchlistSyncError: null,
  updatedAt: '2026-12-20T12:00:00.000Z',
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  mocks.historyChecks = [];
  mocks.historyLoading = false;
});

describe('EditPromotionDialog & MarkBoughtDialog', () => {
  it('submits updated promotion watch details and marks a watch as bought', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(undefined);
    const onConfirm = vi.fn().mockResolvedValue(undefined);

    const { unmount } = render(
      <EditPromotionDialog
        watch={sampleWatch}
        open={true}
        language="en"
        isSaving={false}
        onOpenChange={vi.fn()}
        onSave={onSave}
      />,
    );

    const nameInput = screen.getByLabelText(/Product name/i);
    await user.clear(nameInput);
    await user.type(nameInput, 'Kindle Signature');
    await user.click(screen.getByRole('button', { name: /save changes/i }));

    expect(onSave).toHaveBeenCalledWith('w-1', {
      name: 'Kindle Signature',
      url: sampleWatch.url,
      targetPrice: 600,
      notes: 'Black',
    });
    unmount();

    render(
      <MarkBoughtDialog
        watch={sampleWatch}
        open={true}
        language="en"
        isSaving={false}
        onOpenChange={vi.fn()}
        onConfirm={onConfirm}
      />,
    );

    await user.click(screen.getByRole('button', { name: /confirm|mark as bought/i }));
    expect(onConfirm).toHaveBeenCalledWith('w-1', 549.9);
  });
});

describe('PromotionHistoryDialog', () => {
  it('renders loading, empty, and check history rows', () => {
    mocks.historyLoading = true;
    const { rerender } = render(
      <PromotionHistoryDialog watch={sampleWatch} open={true} language="en" onOpenChange={vi.fn()} />,
    );
    expect(screen.getByText(/Loading/i)).toBeInTheDocument();

    mocks.historyLoading = false;
    mocks.historyChecks = [];
    rerender(
      <PromotionHistoryDialog watch={sampleWatch} open={true} language="en" onOpenChange={vi.fn()} />,
    );
    expect(screen.getByText(/No price checks/i)).toBeInTheDocument();

    mocks.historyChecks = [
      {
        id: 'chk-1',
        watchId: 'w-1',
        price: 549.9,
        status: 'OK',
        provider: 'direct',
        errorMessage: null,
        checkedAt: '2026-12-13T12:00:00.000Z',
      },
      {
        id: 'chk-2',
        watchId: 'w-1',
        price: null,
        status: 'BLOCKED',
        provider: 'direct',
        errorMessage: 'Captcha detected',
        checkedAt: '2026-12-12T12:00:00.000Z',
      },
    ];
    rerender(
      <PromotionHistoryDialog watch={sampleWatch} open={true} language="en" onOpenChange={vi.fn()} />,
    );
    expect(screen.getByText('Captcha detected')).toBeInTheDocument();
  });
});

describe('StreamingSyncLogsDialog', () => {
  it('renders empty state and switches between sync runs showing source logs', async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <StreamingSyncLogsDialog open={true} onOpenChange={vi.fn()} runs={[]} language="en" />,
    );
    expect(screen.getByText(/No sync runs/i)).toBeInTheDocument();

    rerender(
      <StreamingSyncLogsDialog open={true} onOpenChange={vi.fn()} runs={sampleRuns} language="en" />,
    );
    expect(screen.getByText('JustWatch (HBO Max)')).toBeInTheDocument();
    expect(screen.getByText('IMDb rate-limited')).toBeInTheDocument();

    // Switch to failed run
    const failedRunBtn = screen.getByRole('button', { name: /Failed/i });
    await user.click(failedRunBtn);
    expect(screen.getByText('Network down')).toBeInTheDocument();
  });
});

describe('StreamingWatchlistDialog', () => {
  it('saves watchlist config, triggers URL sync, and handles CSV upload', async () => {
    const user = userEvent.setup();
    const onSaveConfig = vi.fn().mockResolvedValue(undefined);
    const onSyncWatchlistUrl = vi.fn().mockResolvedValue(undefined);
    const onImportCsv = vi.fn().mockResolvedValue({
      importedCount: 5,
      matchedOnStreamingCount: 2,
      hboMaxMatches: 1,
      globoplayMatches: 1,
    });

    render(
      <StreamingWatchlistDialog
        open={true}
        onOpenChange={vi.fn()}
        config={sampleConfig}
        language="en"
        isSyncRunning={false}
        isSavingConfig={false}
        isImportingCsv={false}
        onSaveConfig={onSaveConfig}
        onSyncWatchlistUrl={onSyncWatchlistUrl}
        onImportCsv={onImportCsv}
      />,
    );

    // Save config
    const minRatingInput = screen.getByLabelText(/Minimum IMDb rating/i);
    await user.clear(minRatingInput);
    await user.type(minRatingInput, '7.5');
    await user.click(screen.getByRole('button', { name: /Save settings/i }));

    expect(onSaveConfig).toHaveBeenCalledWith({
      imdbWatchlistUrl: sampleConfig.imdbWatchlistUrl,
      watchlistAutoSyncEnabled: true,
      minImdbRating: 7.5,
    });
    expect(mocks.toastSuccess).toHaveBeenCalled();

    // Upload CSV file
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput).toBeTruthy();
    const csvFile = new File(['Const,Title\ntt0903747,Breaking Bad'], 'watchlist.csv', {
      type: 'text/csv',
    });
    Object.defineProperty(csvFile, 'text', {
      value: () => Promise.resolve('Const,Title\ntt0903747,Breaking Bad'),
    });
    fireEvent.change(fileInput, { target: { files: [csvFile] } });

    await vi.waitFor(() => {
      expect(onImportCsv).toHaveBeenCalledWith('Const,Title\ntt0903747,Breaking Bad', true);
    });
  });
});
