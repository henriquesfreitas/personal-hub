import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient, StreamingPlatform } from '../generated/prisma/client.js';
import {
  importImdbWatchlistCsv,
  runStreamingSync,
} from '../services/streaming/streaming-sync-service.js';
import type { CatalogSliceFetchResult } from '../services/streaming/types.js';

interface FakeTitleRow {
  id: string;
  imdbId: string | null;
  justwatchId: string | null;
  title: string;
  originalTitle: string | null;
  mediaType: 'MOVIE' | 'SERIES';
  releaseYear: number | null;
  imdbRating: number | null;
  imdbVotes: number | null;
  runtimeMinutes: number | null;
  genres: string[];
  synopsis: string | null;
  posterUrl: string | null;
  imdbUrl: string | null;
  justwatchUrl: string | null;
  platforms: StreamingPlatform[];
  hboMaxUrl: string | null;
  globoplayUrl: string | null;
  inWatchlist: boolean;
  watchlistPosition: number | null;
  watchlistAddedAt: Date | null;
  watchlistAvailableAt: Date | null;
  watchlistAvailableNotifiedAt: Date | null;
  watchlistAvailableSeenAt: Date | null;
  isViewed: boolean;
  viewedAt: Date | null;
  notes: string | null;
  catalogFirstSeenAt: Date | null;
  catalogLastSeenAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

function createFakeDb(initialTitles: FakeTitleRow[] = []) {
  let nextId = initialTitles.length + 1;
  const rows = initialTitles.map((row) => ({ ...row, platforms: [...row.platforms], genres: [...row.genres] }));
  const runs: Array<Record<string, unknown>> = [];
  const sourceLogs: Array<Record<string, unknown>> = [];
  let config = {
    id: 'default',
    minImdbRating: 7.0,
    lastWatchlistSyncAt: null as Date | null,
    lastWatchlistSyncSource: null as string | null,
    lastWatchlistSyncStatus: null as string | null,
    lastWatchlistSyncError: null as string | null,
    updatedAt: new Date(),
  };

  const db = {
    streamingConfig: {
      findUnique: vi.fn(async () => ({ ...config })),
      upsert: vi.fn(async () => ({ ...config })),
      update: vi.fn(async ({ data }: { data: Partial<typeof config> }) => {
        config = { ...config, ...data, updatedAt: new Date() };
        return { ...config };
      }),
    },
    streamingSyncRun: {
      updateMany: vi.fn(async () => ({ count: 0 })),
      findFirst: vi.fn(async () => null),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const run = { id: `run-${String(runs.length + 1)}`, startedAt: new Date(), ...data };
        runs.push(run);
        return run;
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const found = runs.find((r) => r['id'] === where.id);
        if (found) Object.assign(found, data);
        return found;
      }),
    },
    streamingSyncSourceLog: {
      createMany: vi.fn(async ({ data }: { data: Array<Record<string, unknown>> }) => {
        sourceLogs.push(...data);
        return { count: data.length };
      }),
    },
    streamingTitle: {
      findMany: vi.fn(async (args?: { where?: Record<string, unknown> }) => {
        if (!args?.where) return rows.map((r) => ({ ...r }));
        const where = args.where;
        return rows.filter((r) => {
          if (where['inWatchlist'] !== undefined && r.inWatchlist !== where['inWatchlist']) return false;
          if (where['isViewed'] !== undefined && r.isViewed !== where['isViewed']) return false;
          if (where['watchlistAvailableAt'] === null && r.watchlistAvailableAt !== null) return false;
          if (where['watchlistAvailableNotifiedAt'] === null && r.watchlistAvailableNotifiedAt !== null) return false;
          if (where['watchlistAvailableSeenAt'] === null && r.watchlistAvailableSeenAt !== null) return false;
          const plat = where['platforms'] as { isEmpty?: boolean } | undefined;
          if (plat?.isEmpty === false && r.platforms.length === 0) return false;
          return true;
        });
      }),
      create: vi.fn(async ({ data }: { data: Partial<FakeTitleRow> }) => {
        const now = new Date();
        const created: FakeTitleRow = {
          id: `title-${String(nextId++)}`,
          imdbId: data.imdbId ?? null,
          justwatchId: data.justwatchId ?? null,
          title: data.title ?? '',
          originalTitle: data.originalTitle ?? null,
          mediaType: data.mediaType ?? 'MOVIE',
          releaseYear: data.releaseYear ?? null,
          imdbRating: data.imdbRating ?? null,
          imdbVotes: data.imdbVotes ?? null,
          runtimeMinutes: data.runtimeMinutes ?? null,
          genres: data.genres ?? [],
          synopsis: data.synopsis ?? null,
          posterUrl: data.posterUrl ?? null,
          imdbUrl: data.imdbUrl ?? null,
          justwatchUrl: data.justwatchUrl ?? null,
          platforms: data.platforms ?? [],
          hboMaxUrl: data.hboMaxUrl ?? null,
          globoplayUrl: data.globoplayUrl ?? null,
          inWatchlist: data.inWatchlist ?? false,
          watchlistPosition: data.watchlistPosition ?? null,
          watchlistAddedAt: data.watchlistAddedAt ?? null,
          watchlistAvailableAt: data.watchlistAvailableAt ?? null,
          watchlistAvailableNotifiedAt: data.watchlistAvailableNotifiedAt ?? null,
          watchlistAvailableSeenAt: data.watchlistAvailableSeenAt ?? null,
          isViewed: data.isViewed ?? false,
          viewedAt: data.viewedAt ?? null,
          notes: data.notes ?? null,
          catalogFirstSeenAt: data.catalogFirstSeenAt ?? null,
          catalogLastSeenAt: data.catalogLastSeenAt ?? null,
          createdAt: now,
          updatedAt: now,
        };
        rows.push(created);
        return { ...created };
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<FakeTitleRow> }) => {
        const idx = rows.findIndex((r) => r.id === where.id);
        if (idx === -1) throw new Error('Row not found');
        rows[idx] = { ...rows[idx]!, ...data, updatedAt: new Date() };
        return { ...rows[idx]! };
      }),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { id: { in: string[] } };
          data: Partial<FakeTitleRow>;
        }) => {
          let count = 0;
          for (let i = 0; i < rows.length; i += 1) {
            if (where.id.in.includes(rows[i]!.id)) {
              rows[i] = { ...rows[i]!, ...data, updatedAt: new Date() };
              count += 1;
            }
          }
          return { count };
        },
      ),
    },
  };

  return {
    db: db as unknown as PrismaClient,
    rows,
    runs,
    sourceLogs,
    getConfig: () => config,
  };
}

function makeSlice(
  platform: StreamingPlatform,
  mediaType: 'MOVIE' | 'SERIES',
  status: 'OK' | 'ERROR',
  items: CatalogSliceFetchResult['items'] = [],
): CatalogSliceFetchResult {
  return {
    platform,
    mediaType,
    items,
    sourceLog: {
      sourceKey: `justwatch_${platform.toLowerCase()}_${mediaType.toLowerCase()}`,
      sourceName: `${platform} ${mediaType}`,
      status,
      httpStatus: status === 'OK' ? 200 : 500,
      itemsFetched: items.length,
      itemsMatched: items.length,
      durationMs: 10,
      warningMessage: null,
      errorMessage: status === 'ERROR' ? 'Upstream error' : null,
    },
  };
}

describe('streaming-sync-service', () => {
  it('deduplicates across imdbId & justwatchId, preserves isViewed/notes, and guards partial failures', async () => {
    const viewedAt = new Date('2026-10-01T12:00:00Z');
    const fake = createFakeDb([
      {
        id: 'existing-1',
        imdbId: null,
        justwatchId: 'tm100',
        title: 'Old Title',
        originalTitle: null,
        mediaType: 'MOVIE',
        releaseYear: 2020,
        imdbRating: 8.2,
        imdbVotes: 50000,
        runtimeMinutes: 120,
        genres: ['Drama'],
        synopsis: null,
        posterUrl: null,
        imdbUrl: null,
        justwatchUrl: null,
        platforms: ['HBO_MAX', 'GLOBOPLAY'],
        hboMaxUrl: 'https://play.max.com/old',
        globoplayUrl: 'https://globoplay.globo.com/old',
        inWatchlist: true,
        watchlistPosition: 1,
        watchlistAddedAt: viewedAt,
        watchlistAvailableAt: null,
        watchlistAvailableNotifiedAt: null,
        watchlistAvailableSeenAt: null,
        isViewed: true,
        viewedAt,
        notes: 'Loved this!',
        catalogFirstSeenAt: viewedAt,
        catalogLastSeenAt: viewedAt,
        createdAt: viewedAt,
        updatedAt: viewedAt,
      },
      {
        id: 'existing-globo-only',
        imdbId: 'tt8888888',
        justwatchId: 'ts88',
        title: 'Globoplay Show',
        originalTitle: null,
        mediaType: 'SERIES',
        releaseYear: 2022,
        imdbRating: 7.5,
        imdbVotes: 12000,
        runtimeMinutes: 50,
        genres: ['Drama'],
        synopsis: null,
        posterUrl: null,
        imdbUrl: 'https://www.imdb.com/title/tt8888888/',
        justwatchUrl: null,
        platforms: ['GLOBOPLAY'],
        hboMaxUrl: null,
        globoplayUrl: 'https://globoplay.globo.com/keep-me',
        inWatchlist: true,
        watchlistPosition: 2,
        watchlistAddedAt: viewedAt,
        watchlistAvailableAt: null,
        watchlistAvailableNotifiedAt: null,
        watchlistAvailableSeenAt: null,
        isViewed: false,
        viewedAt: null,
        notes: null,
        catalogFirstSeenAt: viewedAt,
        catalogLastSeenAt: viewedAt,
        createdAt: viewedAt,
        updatedAt: viewedAt,
      },
    ]);

    const summary = await runStreamingSync(fake.db, {
      trigger: 'MANUAL_UI',
      scope: 'ALL',
      resolvePackagesImpl: async () => ({ HBO_MAX: ['mxx'], GLOBOPLAY: ['glb'], warningMessage: null }),
      fetchCatalogSliceImpl: async (platform, mediaType) => {
        if (platform === 'HBO_MAX' && mediaType === 'MOVIE') {
          return makeSlice('HBO_MAX', 'MOVIE', 'OK', [
            {
              imdbId: 'tt1000000',
              justwatchId: 'tm100',
              title: 'Updated Title',
              originalTitle: 'Updated Original',
              mediaType: 'MOVIE',
              releaseYear: 2020,
              imdbRating: 8.3,
              imdbVotes: 55000,
              runtimeMinutes: 120,
              genres: ['Drama'],
              synopsis: 'Great film.',
              posterUrl: 'https://images.justwatch.com/poster/1/s332/a.jpg',
              imdbUrl: 'https://www.imdb.com/title/tt1000000/',
              justwatchUrl: 'https://www.justwatch.com/br/filme/a',
              platform: 'HBO_MAX',
              platformUrl: 'https://play.max.com/new',
            },
          ]);
        }
        if (platform === 'HBO_MAX' && mediaType === 'SERIES') {
          return makeSlice('HBO_MAX', 'SERIES', 'OK', []);
        }
        if (platform === 'GLOBOPLAY' && mediaType === 'MOVIE') {
          return makeSlice('GLOBOPLAY', 'MOVIE', 'OK', []);
        }
        // Globoplay SERIES fails -> Globoplay flags MUST NOT be pruned!
        return makeSlice('GLOBOPLAY', 'SERIES', 'ERROR', []);
      },
      lookupAvailabilityImpl: async () => ({ matches: [], checkedCount: 0, errorMessage: null }),
    });

    expect(summary.status).toBe('PARTIAL');
    expect(summary.sourcesCheckedCount).toBe(4);
    expect(summary.watchlistTitlesFetchedCount).toBe(0);

    const updatedFirst = fake.rows.find((r) => r.id === 'existing-1')!;
    expect(updatedFirst.imdbId).toBe('tt1000000');
    expect(updatedFirst.isViewed).toBe(true);
    expect(updatedFirst.viewedAt).toEqual(viewedAt);
    expect(updatedFirst.notes).toBe('Loved this!');
    expect(updatedFirst.inWatchlist).toBe(true);
    expect(updatedFirst.platforms).toContain('HBO_MAX');
    expect(updatedFirst.platforms).toContain('GLOBOPLAY');

    const globoShow = fake.rows.find((r) => r.id === 'existing-globo-only')!;
    expect(globoShow.platforms).toContain('GLOBOPLAY');
    expect(globoShow.inWatchlist).toBe(true);
    expect(fake.sourceLogs.some((log) => log['sourceKey'] === 'imdb_watchlist')).toBe(false);
  });

  it('syncs catalogs cleanly without fetching IMDb public URLs and refreshes CSV-imported watchlist availability', async () => {
    const importedAt = new Date('2026-10-01T12:00:00Z');
    const fake = createFakeDb([
      {
        id: 'csv-wl-1',
        imdbId: 'tt0555555',
        justwatchId: null,
        title: 'CSV Watchlist Movie',
        originalTitle: 'CSV Watchlist Movie',
        mediaType: 'MOVIE',
        releaseYear: 2023,
        imdbRating: 6.8,
        imdbVotes: 5000,
        runtimeMinutes: 100,
        genres: ['Comedy'],
        synopsis: null,
        posterUrl: null,
        imdbUrl: 'https://www.imdb.com/title/tt0555555/',
        justwatchUrl: null,
        platforms: [],
        hboMaxUrl: null,
        globoplayUrl: null,
        inWatchlist: true,
        watchlistPosition: 1,
        watchlistAddedAt: importedAt,
        watchlistAvailableAt: null,
        watchlistAvailableNotifiedAt: null,
        watchlistAvailableSeenAt: null,
        isViewed: false,
        viewedAt: null,
        notes: null,
        catalogFirstSeenAt: null,
        catalogLastSeenAt: null,
        createdAt: importedAt,
        updatedAt: importedAt,
      },
    ]);
    const lookupSpy = vi.fn(async () => ({ matches: [], checkedCount: 1, errorMessage: null }));

    const summary = await runStreamingSync(fake.db, {
      trigger: 'SCHEDULED',
      scope: 'ALL',
      resolvePackagesImpl: async () => ({ HBO_MAX: ['mxx'], GLOBOPLAY: ['glb'], warningMessage: null }),
      fetchCatalogSliceImpl: async (platform, mediaType) => makeSlice(platform, mediaType, 'OK', []),
      lookupAvailabilityImpl: lookupSpy,
    });

    expect(summary.status).toBe('SUCCESS');
    expect(summary.sourcesCheckedCount).toBe(4);
    expect(summary.sourcesSucceededCount).toBe(4);
    expect(lookupSpy).toHaveBeenCalledOnce();
    expect(fake.rows[0]?.inWatchlist).toBe(true);
  });

  it('imports IMDb Watchlist CSV authoritatively and preserves viewed state while checking availability', async () => {
    const viewedAt = new Date('2026-09-01T00:00:00Z');
    const fake = createFakeDb([
      {
        id: 'existing-wl',
        imdbId: 'tt0903747',
        justwatchId: 'ts1',
        title: 'Breaking Bad',
        originalTitle: 'Breaking Bad',
        mediaType: 'SERIES',
        releaseYear: 2008,
        imdbRating: 9.5,
        imdbVotes: 2000000,
        runtimeMinutes: 49,
        genres: ['Crime'],
        synopsis: null,
        posterUrl: null,
        imdbUrl: 'https://www.imdb.com/title/tt0903747/',
        justwatchUrl: null,
        platforms: ['HBO_MAX'],
        hboMaxUrl: 'https://play.max.com/bb',
        globoplayUrl: null,
        inWatchlist: true,
        watchlistPosition: 1,
        watchlistAddedAt: viewedAt,
        watchlistAvailableAt: viewedAt,
        watchlistAvailableNotifiedAt: viewedAt,
        watchlistAvailableSeenAt: viewedAt,
        isViewed: true,
        viewedAt,
        notes: 'Classic!',
        catalogFirstSeenAt: viewedAt,
        catalogLastSeenAt: viewedAt,
        createdAt: viewedAt,
        updatedAt: viewedAt,
      },
      {
        id: 'removed-from-wl',
        imdbId: 'tt0000099',
        justwatchId: null,
        title: 'Removed Title',
        originalTitle: null,
        mediaType: 'MOVIE',
        releaseYear: 1999,
        imdbRating: 7.2,
        imdbVotes: 1000,
        runtimeMinutes: 90,
        genres: [],
        synopsis: null,
        posterUrl: null,
        imdbUrl: 'https://www.imdb.com/title/tt0000099/',
        justwatchUrl: null,
        platforms: [],
        hboMaxUrl: null,
        globoplayUrl: null,
        inWatchlist: true,
        watchlistPosition: 2,
        watchlistAddedAt: viewedAt,
        watchlistAvailableAt: null,
        watchlistAvailableNotifiedAt: null,
        watchlistAvailableSeenAt: null,
        isViewed: false,
        viewedAt: null,
        notes: null,
        catalogFirstSeenAt: null,
        catalogLastSeenAt: null,
        createdAt: viewedAt,
        updatedAt: viewedAt,
      },
    ]);

    const csv = [
      'Position,Const,Created,Title,Original Title,URL,Title Type,IMDb Rating,Runtime (mins),Year,Genres,Num Votes',
      '1,tt0903747,2026-01-01,Breaking Bad,Breaking Bad,https://www.imdb.com/title/tt0903747/,tvSeries,9.5,49,2008,"Crime, Drama",2200000',
      '2,tt0555555,2026-02-01,Globoplay Film,Globoplay Film,https://www.imdb.com/title/tt0555555/,movie,6.9,100,2023,Comedy,3000',
    ].join('\n');

    const result = await importImdbWatchlistCsv(fake.db, csv, {
      resolvePackagesImpl: async () => ({ HBO_MAX: ['mxx'], GLOBOPLAY: ['glb'], warningMessage: null }),
      lookupAvailabilityImpl: async (candidates) => {
        expect(candidates.map((c) => c.imdbId)).toEqual(['tt0555555']);
        return {
          checkedCount: 1,
          errorMessage: null,
          matches: [
            {
              imdbId: 'tt0555555',
              justwatchId: 'tm55',
              justwatchUrl: 'https://www.justwatch.com/br/filme/55',
              posterUrl: 'https://images.justwatch.com/poster/55/s332/a.jpg',
              synopsis: 'Funny movie.',
              imdbRating: 6.9,
              imdbVotes: 3000,
              platforms: ['GLOBOPLAY'],
              hboMaxUrl: null,
              globoplayUrl: 'https://globoplay.globo.com/55',
            },
          ],
        };
      },
    });

    expect(result).toMatchObject({
      importedCount: 2,
      removedFromWatchlistCount: 1,
      matchedOnStreamingCount: 2,
      hboMaxMatches: 1,
      globoplayMatches: 1,
      availabilityCheckedCount: 1,
    });

    const bb = fake.rows.find((r) => r.imdbId === 'tt0903747')!;
    expect(bb.isViewed).toBe(true);
    expect(bb.notes).toBe('Classic!');
    expect(bb.inWatchlist).toBe(true);

    const removed = fake.rows.find((r) => r.id === 'removed-from-wl')!;
    expect(removed.inWatchlist).toBe(false);

    const newGloboFilm = fake.rows.find((r) => r.imdbId === 'tt0555555')!;
    expect(newGloboFilm.watchlistAvailableAt).toBeInstanceOf(Date);
    expect(newGloboFilm.watchlistAvailableSeenAt).toBeNull();
    expect(result.newlyAvailableCount).toBe(1);

    expect(fake.getConfig().lastWatchlistSyncSource).toBe('CSV_IMPORT');
    expect(fake.getConfig().lastWatchlistSyncStatus).toBe('OK');
  });

  it('stamps in-app availability, notifies Telegram on WATCHLIST_ONLY sync, and resets markers after clean platform exit', async () => {
    const initialDate = new Date('2026-10-01T12:00:00Z');
    const firstAppearDate = new Date('2026-12-20T12:45:00Z');
    const exitDate = new Date('2026-12-21T12:45:00Z');
    const returnDate = new Date('2026-12-25T12:45:00Z');

    const fake = createFakeDb([
      {
        id: 'wl-movie',
        imdbId: 'tt1234567',
        justwatchId: null,
        title: 'Dune',
        originalTitle: 'Dune',
        mediaType: 'MOVIE',
        releaseYear: 2021,
        imdbRating: 8.0,
        imdbVotes: 900000,
        runtimeMinutes: 155,
        genres: ['Sci-Fi'],
        synopsis: null,
        posterUrl: null,
        imdbUrl: 'https://www.imdb.com/title/tt1234567/',
        justwatchUrl: null,
        platforms: [],
        hboMaxUrl: null,
        globoplayUrl: null,
        inWatchlist: true,
        watchlistPosition: 1,
        watchlistAddedAt: initialDate,
        watchlistAvailableAt: null,
        watchlistAvailableNotifiedAt: null,
        watchlistAvailableSeenAt: null,
        isViewed: false,
        viewedAt: null,
        notes: null,
        catalogFirstSeenAt: null,
        catalogLastSeenAt: null,
        createdAt: initialDate,
        updatedAt: initialDate,
      },
    ]);

    const telegramFetch = vi.fn<typeof fetch>().mockResolvedValue(new Response('ok', { status: 200 }));

    // 1. Movie appears on HBO Max during a manual UI sync (WATCHLIST_ONLY mode)
    const appearSummary = await runStreamingSync(fake.db, {
      trigger: 'MANUAL_UI',
      scope: 'CATALOG',
      now: firstAppearDate,
      notifyTelegramMode: 'WATCHLIST_ONLY',
      notificationOptions: { botToken: 'tok', chatId: '123', fetchImpl: telegramFetch },
      resolvePackagesImpl: async () => ({ HBO_MAX: ['mxx'], GLOBOPLAY: ['glb'], warningMessage: null }),
      fetchCatalogSliceImpl: async (platform, mediaType) => {
        if (platform === 'HBO_MAX' && mediaType === 'MOVIE') {
          return makeSlice('HBO_MAX', 'MOVIE', 'OK', [
            {
              imdbId: 'tt1234567',
              justwatchId: 'tm123',
              title: 'Dune',
              originalTitle: 'Dune',
              mediaType: 'MOVIE',
              releaseYear: 2021,
              imdbRating: 8.0,
              imdbVotes: 900000,
              runtimeMinutes: 155,
              genres: ['Sci-Fi'],
              synopsis: null,
              posterUrl: null,
              imdbUrl: 'https://www.imdb.com/title/tt1234567/',
              justwatchUrl: 'https://www.justwatch.com/br/filme/dune',
              platform: 'HBO_MAX',
              platformUrl: 'https://play.max.com/dune',
            },
          ]);
        }
        return makeSlice(platform, mediaType, 'OK', []);
      },
      lookupAvailabilityImpl: async () => ({ matches: [], checkedCount: 0, errorMessage: null }),
    });

    expect(appearSummary.telegramNotified).toBe(true);
    expect(telegramFetch).toHaveBeenCalledTimes(1);
    const duneAfterAppear = fake.rows.find((r) => r.id === 'wl-movie')!;
    expect(duneAfterAppear.watchlistAvailableAt).toEqual(firstAppearDate);
    expect(duneAfterAppear.watchlistAvailableNotifiedAt).toEqual(firstAppearDate);
    expect(duneAfterAppear.watchlistAvailableSeenAt).toBeNull();

    // User dismisses the in-app notification
    duneAfterAppear.watchlistAvailableSeenAt = firstAppearDate;

    // 2. Movie cleanly leaves HBO Max (both slices OK) -> resets availability notification markers
    await runStreamingSync(fake.db, {
      trigger: 'SCHEDULED',
      scope: 'CATALOG',
      now: exitDate,
      notifyTelegram: true,
      notificationOptions: { botToken: 'tok', chatId: '123', fetchImpl: telegramFetch },
      resolvePackagesImpl: async () => ({ HBO_MAX: ['mxx'], GLOBOPLAY: ['glb'], warningMessage: null }),
      fetchCatalogSliceImpl: async (platform, mediaType) => makeSlice(platform, mediaType, 'OK', []),
      lookupAvailabilityImpl: async () => ({ matches: [], checkedCount: 0, errorMessage: null }),
    });

    const duneAfterExit = fake.rows.find((r) => r.id === 'wl-movie')!;
    expect(duneAfterExit.platforms).toEqual([]);
    expect(duneAfterExit.watchlistAvailableAt).toBeNull();
    expect(duneAfterExit.watchlistAvailableNotifiedAt).toBeNull();
    expect(duneAfterExit.watchlistAvailableSeenAt).toBeNull();
    expect(telegramFetch).toHaveBeenCalledTimes(1);

    // 3. Movie later returns on Globoplay -> triggers fresh Telegram + in-app notification
    const returnSummary = await runStreamingSync(fake.db, {
      trigger: 'SCHEDULED',
      scope: 'CATALOG',
      now: returnDate,
      notifyTelegram: true,
      notificationOptions: { botToken: 'tok', chatId: '123', fetchImpl: telegramFetch },
      resolvePackagesImpl: async () => ({ HBO_MAX: ['mxx'], GLOBOPLAY: ['glb'], warningMessage: null }),
      fetchCatalogSliceImpl: async (platform, mediaType) => {
        if (platform === 'GLOBOPLAY' && mediaType === 'MOVIE') {
          return makeSlice('GLOBOPLAY', 'MOVIE', 'OK', [
            {
              imdbId: 'tt1234567',
              justwatchId: 'tm123',
              title: 'Dune',
              originalTitle: 'Dune',
              mediaType: 'MOVIE',
              releaseYear: 2021,
              imdbRating: 8.0,
              imdbVotes: 900000,
              runtimeMinutes: 155,
              genres: ['Sci-Fi'],
              synopsis: null,
              posterUrl: null,
              imdbUrl: 'https://www.imdb.com/title/tt1234567/',
              justwatchUrl: 'https://www.justwatch.com/br/filme/dune',
              platform: 'GLOBOPLAY',
              platformUrl: 'https://globoplay.globo.com/dune',
            },
          ]);
        }
        return makeSlice(platform, mediaType, 'OK', []);
      },
      lookupAvailabilityImpl: async () => ({ matches: [], checkedCount: 0, errorMessage: null }),
    });

    expect(returnSummary.telegramNotified).toBe(true);
    expect(telegramFetch).toHaveBeenCalledTimes(2);
    const duneAfterReturn = fake.rows.find((r) => r.id === 'wl-movie')!;
    expect(duneAfterReturn.watchlistAvailableAt).toEqual(returnDate);
    expect(duneAfterReturn.watchlistAvailableNotifiedAt).toEqual(returnDate);
    expect(duneAfterReturn.watchlistAvailableSeenAt).toBeNull();
  });

  it('notifies Telegram on CSV import when newly available watchlist titles match and Telegram is configured', async () => {
    const now = new Date('2026-12-28T15:00:00Z');
    const fake = createFakeDb([]);
    const telegramFetch = vi.fn<typeof fetch>().mockResolvedValue(new Response('ok', { status: 200 }));

    const csv = [
      'Position,Const,Created,Title,Original Title,URL,Title Type,IMDb Rating,Runtime (mins),Year,Genres,Num Votes',
      '1,tt14961016,2026-12-01,Ainda Estou Aqui,Ainda Estou Aqui,https://www.imdb.com/title/tt14961016/,movie,8.5,137,2024,Drama,150000',
    ].join('\n');

    const result = await importImdbWatchlistCsv(fake.db, csv, {
      now,
      notificationOptions: { botToken: 'tok', chatId: '123', fetchImpl: telegramFetch },
      resolvePackagesImpl: async () => ({ HBO_MAX: ['mxx'], GLOBOPLAY: ['glb'], warningMessage: null }),
      lookupAvailabilityImpl: async () => ({
        checkedCount: 1,
        errorMessage: null,
        matches: [
          {
            imdbId: 'tt14961016',
            justwatchId: 'tm149',
            justwatchUrl: 'https://www.justwatch.com/br/filme/ainda-estou-aqui',
            posterUrl: null,
            synopsis: null,
            imdbRating: 8.5,
            imdbVotes: 150000,
            platforms: ['GLOBOPLAY'],
            hboMaxUrl: null,
            globoplayUrl: 'https://globoplay.globo.com/ainda-estou-aqui',
          },
        ],
      }),
    });

    expect(result.newlyAvailableCount).toBe(1);
    expect(result.telegramNotified).toBe(true);
    expect(telegramFetch).toHaveBeenCalledTimes(1);

    const row = fake.rows.find((r) => r.imdbId === 'tt14961016')!;
    expect(row.watchlistAvailableAt).toEqual(now);
    expect(row.watchlistAvailableNotifiedAt).toEqual(now);
    expect(row.watchlistAvailableSeenAt).toBeNull();
  });
});
