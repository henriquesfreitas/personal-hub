import React from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LanguageProvider } from '@/contexts/language-context';
import { ThemeProvider } from '@/contexts/theme-context';
import { StreamingPage } from '@/pages/StreamingPage';
import type { StreamingTitlesResponse } from '@/types/streaming';

const apiMocks = vi.hoisted(() => ({
  fetchStreamingTitles: vi.fn(),
  updateStreamingTitle: vi.fn(),
  updateStreamingConfig: vi.fn(),
  triggerStreamingSync: vi.fn(),
  fetchStreamingRuns: vi.fn(),
  importWatchlistCsv: vi.fn(),
}));

vi.mock('@/contexts/auth-context', () => ({
  useAuth: () => ({
    admin: { id: 'admin-1', username: 'admin_finance', permissions: ['INVESTMENTS', 'ADMIN'] },
    logout: vi.fn(),
  }),
}));

vi.mock('@/services/streaming-api-client', () => ({
  fetchStreamingTitles: apiMocks.fetchStreamingTitles,
  updateStreamingTitle: apiMocks.updateStreamingTitle,
  fetchStreamingConfig: vi.fn(),
  updateStreamingConfig: apiMocks.updateStreamingConfig,
  triggerStreamingSync: apiMocks.triggerStreamingSync,
  fetchStreamingRuns: apiMocks.fetchStreamingRuns,
  importWatchlistCsv: apiMocks.importWatchlistCsv,
}));

const sampleResponse: StreamingTitlesResponse = {
  items: [
    {
      id: 'title-1',
      imdbId: 'tt0903747',
      justwatchId: 'ts1',
      title: 'Breaking Bad',
      originalTitle: 'Breaking Bad',
      mediaType: 'SERIES',
      releaseYear: 2008,
      imdbRating: 9.5,
      imdbVotes: 2200000,
      runtimeMinutes: 49,
      genres: ['Crime', 'Drama'],
      synopsis: 'A chemistry teacher turns to manufacturing.',
      posterUrl: 'https://images.justwatch.com/poster/1/s332/bb.jpg',
      imdbUrl: 'https://www.imdb.com/title/tt0903747/',
      justwatchUrl: 'https://www.justwatch.com/br/serie/breaking-bad',
      platforms: ['HBO_MAX'],
      hboMaxUrl: 'https://play.max.com/bb',
      globoplayUrl: null,
      inWatchlist: true,
      watchlistPosition: 1,
      watchlistAddedAt: '2026-01-01T00:00:00.000Z',
      watchlistAvailableNotifiedAt: null,
      isViewed: false,
      viewedAt: null,
      notes: null,
      catalogFirstSeenAt: '2026-01-01T00:00:00.000Z',
      catalogLastSeenAt: '2026-01-01T00:00:00.000Z',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  ],
  pagination: { page: 1, pageSize: 24, total: 1, totalPages: 1 },
  counts: {
    catalogTotal: 120,
    catalogUnviewed: 100,
    catalogViewed: 20,
    hboMaxCount: 80,
    globoplayCount: 45,
    watchlistTotal: 10,
    watchlistAvailable: 4,
    watchlistUnviewed: 8,
  },
  availableGenres: ['Crime', 'Drama'],
  config: {
    id: 'default',
    imdbWatchlistUrl: 'https://www.imdb.com/pt/user/ur0000000/watchlist/',
    watchlistAutoSyncEnabled: true,
    minImdbRating: 7.0,
    lastWatchlistSyncAt: '2026-12-20T12:00:00.000Z',
    lastWatchlistSyncSource: 'URL',
    lastWatchlistSyncStatus: 'BLOCKED',
    lastWatchlistSyncError: 'IMDb blocked automated fetch',
    updatedAt: '2026-12-20T12:00:00.000Z',
  },
  activeRun: null,
};

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <MemoryRouter>
      <ThemeProvider>
        <LanguageProvider>
          <QueryClientProvider client={queryClient}>
            <StreamingPage />
          </QueryClientProvider>
        </LanguageProvider>
      </ThemeProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  vi.clearAllMocks();
  apiMocks.fetchStreamingTitles.mockResolvedValue(sampleResponse);
  apiMocks.fetchStreamingRuns.mockResolvedValue({ runs: [] });
  apiMocks.updateStreamingTitle.mockResolvedValue({ ...sampleResponse.items[0]!, isViewed: true });
  apiMocks.triggerStreamingSync.mockResolvedValue({
    run: { id: 'run-1', status: 'RUNNING', trigger: 'MANUAL_UI', startedAt: new Date().toISOString() },
  });
  apiMocks.importWatchlistCsv.mockResolvedValue({
    importedCount: 2,
    removedFromWatchlistCount: 0,
    matchedOnStreamingCount: 1,
    hboMaxMatches: 1,
    globoplayMatches: 0,
    availabilityCheckedCount: 1,
    availabilityLookupError: null,
  });
});

afterEach(() => cleanup());

describe('StreamingPage', () => {
  it('renders catalog cards, stats, defaults minVotes to 1000+, and toggles viewed status', async () => {
    const user = userEvent.setup();
    renderPage();

    const heading = await screen.findByText('Breaking Bad');
    const card = heading.closest('article')!;
    expect(within(card).getByText('HBO Max')).toBeInTheDocument();
    expect(within(card).getByText('In Watchlist')).toBeInTheDocument();
    expect(apiMocks.fetchStreamingTitles).toHaveBeenCalledWith(
      expect.objectContaining({ view: 'CATALOG', viewed: 'UNVIEWED', minVotes: 1000 }),
    );

    await user.click(screen.getByRole('button', { name: 'Mark as viewed' }));
    await waitFor(() => {
      expect(apiMocks.updateStreamingTitle).toHaveBeenCalledWith('title-1', { isViewed: true });
    });
  });

  it('switches to IMDb Watchlist tab, displays BLOCKED banner, and supports CSV import', async () => {
    const user = userEvent.setup();
    renderPage();

    await screen.findByText('Breaking Bad');
    await user.click(screen.getByRole('tab', { name: /IMDb Watchlist/i }));

    await waitFor(() => {
      expect(apiMocks.fetchStreamingTitles).toHaveBeenCalledWith(
        expect.objectContaining({ view: 'WATCHLIST' }),
      );
    });
    expect(screen.getByText(/IMDb blocked the last automated watchlist fetch/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Upload CSV' }));
    const dialog = screen.getByRole('dialog');
    const fileInput = within(dialog).getByLabelText('Choose IMDb .csv file');
    const csvFile = new File(['Const,Title\ntt0903747,Breaking Bad'], 'watchlist.csv', {
      type: 'text/csv',
    });
    fireEvent.change(fileInput, { target: { files: [csvFile] } });

    await waitFor(() => {
      expect(apiMocks.importWatchlistCsv).toHaveBeenCalledWith(
        'Const,Title\ntt0903747,Breaking Bad',
        true,
      );
    });
  });

  it('renders English/original title first with Portuguese title in parentheses when they differ', async () => {
    apiMocks.fetchStreamingTitles.mockResolvedValueOnce({
      ...sampleResponse,
      items: [
        {
          ...sampleResponse.items[0]!,
          id: 'title-2',
          title: 'Um Sonho de Liberdade',
          originalTitle: 'The Shawshank Redemption',
        },
      ],
    });

    renderPage();

    const heading = await screen.findByRole('heading', { level: 3 });
    expect(heading).toHaveTextContent('The Shawshank Redemption (Um Sonho de Liberdade)');
  });

  it('filters by Novelas category and displays Novela badge on cards', async () => {
    apiMocks.fetchStreamingTitles.mockResolvedValue({
      ...sampleResponse,
      items: [
        {
          ...sampleResponse.items[0]!,
          id: 'title-novela',
          title: 'Avenida Brasil',
          originalTitle: 'Avenida Brasil',
          mediaType: 'NOVELA',
          platforms: ['GLOBOPLAY'],
          hboMaxUrl: null,
          globoplayUrl: 'https://globoplay.globo.com/avenida-brasil',
        },
      ],
    });

    renderPage();

    const heading = await screen.findByText('Avenida Brasil');
    const card = heading.closest('article')!;
    expect(within(card).getByText('Novela')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'NOVELA' } });
    await waitFor(() => {
      expect(apiMocks.fetchStreamingTitles).toHaveBeenCalledWith(
        expect.objectContaining({ mediaType: 'NOVELA' }),
      );
    });
  });

  it('appends additional titles seamlessly when loading the next batch', async () => {
    const user = userEvent.setup();
    apiMocks.fetchStreamingTitles
      .mockResolvedValueOnce({
        ...sampleResponse,
        pagination: { page: 1, pageSize: 48, total: 2, totalPages: 2 },
      })
      .mockResolvedValueOnce({
        ...sampleResponse,
        items: [
          {
            ...sampleResponse.items[0]!,
            id: 'title-page-2',
            title: 'Succession',
            originalTitle: 'Succession',
          },
        ],
        pagination: { page: 2, pageSize: 48, total: 2, totalPages: 2 },
      });

    renderPage();

    expect(await screen.findByText('Breaking Bad')).toBeInTheDocument();
    expect(screen.getByText('Showing 1 of 2 titles')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Load more' }));

    expect(await screen.findByText('Succession')).toBeInTheDocument();
    expect(screen.getByText('Breaking Bad')).toBeInTheDocument();
    expect(screen.getByText('Showing all 2 titles')).toBeInTheDocument();
  });

  it('supports switching UI copy between English and Portuguese', async () => {
    renderPage();
    await screen.findByText('Breaking Bad');

    fireEvent.change(screen.getByLabelText('Language'), { target: { value: 'pt' } });
    expect(await screen.findByText('Catálogo de Streaming e Watchlist IMDb')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sincronizar agora' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Marcar como visto' })).toBeInTheDocument();
  });
});
