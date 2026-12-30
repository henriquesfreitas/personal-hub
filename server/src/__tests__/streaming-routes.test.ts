import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import type { PrismaClient } from '../generated/prisma/client.js';
import { errorHandler } from '../middleware/error-middleware.js';
import { createStreamingRouter } from '../routes/streaming-routes.js';
import { ImdbCsvValidationError } from '../services/streaming/imdb-watchlist-service.js';
import { StreamingSyncAlreadyRunningError } from '../services/streaming/streaming-sync-service.js';

const TITLE_ID = '00000000-0000-4000-8000-000000000001';
const MISSING_TITLE_ID = '00000000-0000-4000-8000-000000000099';

function createMockDb() {
  const sampleRow = {
    id: TITLE_ID,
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
    synopsis: 'A chemistry teacher turns to crime.',
    posterUrl: 'https://images.justwatch.com/poster/1/s332/bb.jpg',
    imdbUrl: 'https://www.imdb.com/title/tt0903747/',
    justwatchUrl: 'https://www.justwatch.com/br/serie/breaking-bad',
    platforms: ['HBO_MAX'],
    hboMaxUrl: 'https://play.max.com/bb',
    globoplayUrl: null,
    inWatchlist: true,
    watchlistPosition: 1,
    watchlistAddedAt: new Date('2026-01-01T00:00:00Z'),
    watchlistAvailableAt: new Date('2026-12-20T12:45:00Z'),
    watchlistAvailableNotifiedAt: new Date('2026-12-20T12:45:00Z'),
    watchlistAvailableSeenAt: null,
    isViewed: false,
    viewedAt: null,
    notes: null,
    catalogFirstSeenAt: new Date('2026-01-01T00:00:00Z'),
    catalogLastSeenAt: new Date('2026-01-01T00:00:00Z'),
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
  };

  const config = {
    id: 'default',
    minImdbRating: 7.0,
    lastWatchlistSyncAt: null,
    lastWatchlistSyncSource: null,
    lastWatchlistSyncStatus: null,
    lastWatchlistSyncError: null,
    updatedAt: new Date('2026-01-01T00:00:00Z'),
  };

  const db = {
    $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
      const sql = strings.join(' ');
      if (sql.includes('unnest')) {
        return [{ genre: 'Crime' }, { genre: 'Drama' }];
      }
      return [
        {
          catalogTotal: 1,
          catalogUnviewed: 1,
          catalogViewed: 0,
          hboMaxCount: 1,
          globoplayCount: 0,
          watchlistTotal: 1,
          watchlistAvailable: 1,
          watchlistUnviewed: 1,
        },
      ];
    }),
    streamingTitle: {
      findMany: vi.fn(async () => [sampleRow]),
      count: vi.fn(async () => 1),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
        where.id === TITLE_ID ? sampleRow : null,
      ),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        ...sampleRow,
        ...data,
      })),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    streamingConfig: {
      findUnique: vi.fn(async () => config),
      upsert: vi.fn(async () => config),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        ...config,
        ...data,
      })),
    },
    streamingSyncRun: {
      updateMany: vi.fn(async () => ({ count: 0 })),
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
      create: vi.fn(async () => ({
        id: 'run-1',
        status: 'RUNNING',
        trigger: 'MANUAL_UI',
        startedAt: new Date('2026-12-20T12:00:00Z'),
      })),
    },
  };

  return { db: db as unknown as PrismaClient, mocks: db };
}

describe('streaming-routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('lists filtered & paginated titles with counts, genres, and config without write amplification', async () => {
    const { db, mocks } = createMockDb();
    const app = express();
    app.use(express.json());
    app.use('/api/streaming', createStreamingRouter({ db }));
    app.use(errorHandler);

    const res = await request(app).get(
      '/api/streaming/titles?view=CATALOG&platform=HBO_MAX&minVotes=1000&viewed=UNVIEWED&page=1&pageSize=24',
    );
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0].imdbRating).toBe(9.5);
    expect(res.body.pagination).toEqual({ page: 1, pageSize: 24, total: 1, totalPages: 1 });
    expect(res.body.counts.catalogTotal).toBe(1);
    expect(res.body.counts.watchlistAvailable).toBe(1);
    expect(res.body.availableGenres).toEqual(['Crime', 'Drama']);
    expect(res.body.unreadWatchlistNotifications).toHaveLength(1);
    expect(res.body.unreadWatchlistNotifications[0].id).toBe(TITLE_ID);
    // Normal GET reads config via findUnique and performs no write queries.
    expect(mocks.streamingConfig.findUnique).toHaveBeenCalledOnce();
    expect(mocks.streamingConfig.upsert).not.toHaveBeenCalled();
    expect(mocks.streamingSyncRun.updateMany).not.toHaveBeenCalled();
    expect(mocks.$queryRaw).toHaveBeenCalledTimes(2);

    const novelaRes = await request(app).get('/api/streaming/titles?mediaType=NOVELA');
    expect(novelaRes.status).toBe(200);
  });

  it('lazily recovers a stale RUNNING sync run on GET /titles', async () => {
    const { db, mocks } = createMockDb();
    mocks.streamingSyncRun.findFirst.mockResolvedValueOnce({
      id: 'stale-run',
      status: 'RUNNING',
      trigger: 'SCHEDULED',
      startedAt: new Date(Date.now() - 30 * 60 * 1_000),
    } as never);

    const app = express();
    app.use(express.json());
    app.use('/api/streaming', createStreamingRouter({ db }));
    app.use(errorHandler);

    const res = await request(app).get('/api/streaming/titles');
    expect(res.status).toBe(200);
    expect(res.body.activeRun).toBeNull();
    expect(mocks.streamingSyncRun.updateMany).toHaveBeenCalledOnce();
  });

  it('toggles viewed status and auto-manages viewedAt on PATCH /titles/:id', async () => {
    const { db, mocks } = createMockDb();
    const app = express();
    app.use(express.json());
    app.use('/api/streaming', createStreamingRouter({ db }));
    app.use(errorHandler);

    const res = await request(app)
      .patch(`/api/streaming/titles/${TITLE_ID}`)
      .send({ isViewed: true, notes: 'Must rewatch' });

    expect(res.status).toBe(200);
    expect(res.body.isViewed).toBe(true);
    expect(res.body.viewedAt).toBeTruthy();
    expect(res.body.notes).toBe('Must rewatch');
    expect(mocks.streamingTitle.update).toHaveBeenCalledOnce();

    const notFound = await request(app)
      .patch(`/api/streaming/titles/${MISSING_TITLE_ID}`)
      .send({ isViewed: true });
    expect(notFound.status).toBe(404);
  });

  it('validates minImdbRating on PUT /config', async () => {
    const { db } = createMockDb();
    const app = express();
    app.use(express.json());
    app.use('/api/streaming', createStreamingRouter({ db }));
    app.use(errorHandler);

    const bad = await request(app)
      .put('/api/streaming/config')
      .send({ minImdbRating: 11 });
    expect(bad.status).toBe(400);

    const empty = await request(app).put('/api/streaming/config').send({});
    expect(empty.status).toBe(400);

    const ok = await request(app)
      .put('/api/streaming/config')
      .send({ minImdbRating: 7.5 });
    expect(ok.status).toBe(200);
    expect(ok.body.minImdbRating).toBe(7.5);
  });

  it('returns 202 Accepted on POST /sync, rejects WATCHLIST scope, and returns 409 when a run is already active', async () => {
    const { db, mocks } = createMockDb();
    const executeSync = vi.fn(async () => ({}));
    const app = express();
    app.use(express.json());
    app.use('/api/streaming', createStreamingRouter({ db, executeSync }));
    app.use(errorHandler);

    const invalidScope = await request(app)
      .post('/api/streaming/sync')
      .send({ scope: 'WATCHLIST' });
    expect(invalidScope.status).toBe(400);

    const started = await request(app).post('/api/streaming/sync').send({ scope: 'ALL' });
    expect(started.status).toBe(202);
    expect(started.body.run.id).toBe('run-1');
    expect(executeSync).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        trigger: 'MANUAL_UI',
        scope: 'ALL',
        notifyTelegramMode: 'WATCHLIST_ONLY',
      }),
    );

    mocks.streamingSyncRun.findFirst.mockResolvedValueOnce({ id: 'active-run' } as never);
    const conflict = await request(app).post('/api/streaming/sync').send({ scope: 'CATALOG' });
    expect(conflict.status).toBe(409);
    expect(conflict.body.activeRunId).toBe('active-run');
    expect(StreamingSyncAlreadyRunningError).toBeDefined();
  });

  it('imports CSV and surfaces validation errors as 400', async () => {
    const { db } = createMockDb();
    const importCsv = vi
      .fn()
      .mockResolvedValueOnce({
        importedCount: 3,
        removedFromWatchlistCount: 0,
        matchedOnStreamingCount: 1,
        hboMaxMatches: 1,
        globoplayMatches: 0,
        availabilityCheckedCount: 2,
        availabilityLookupError: null,
      })
      .mockRejectedValueOnce(new ImdbCsvValidationError('Missing Const column'));

    const app = express();
    app.use(express.json({ limit: '6mb' }));
    app.use('/api/streaming', createStreamingRouter({ db, importCsv }));
    app.use(errorHandler);

    const ok = await request(app)
      .post('/api/streaming/watchlist/import-csv')
      .send({ csvText: 'Const,Title\ntt0903747,Breaking Bad' });
    expect(ok.status).toBe(200);
    expect(ok.body.importedCount).toBe(3);

    const bad = await request(app)
      .post('/api/streaming/watchlist/import-csv')
      .send({ csvText: 'bad,csv' });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toContain('Missing Const');
  });

  it('dismisses specific or all watchlist availability notifications via POST /notifications/dismiss', async () => {
    const { db, mocks } = createMockDb();
    const app = express();
    app.use(express.json());
    app.use('/api/streaming', createStreamingRouter({ db }));
    app.use(errorHandler);

    const dismissOne = await request(app)
      .post('/api/streaming/notifications/dismiss')
      .send({ titleIds: [TITLE_ID] });
    expect(dismissOne.status).toBe(200);
    expect(dismissOne.body).toEqual({ dismissedCount: 1 });
    expect(mocks.streamingTitle.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: { in: [TITLE_ID] },
          watchlistAvailableSeenAt: null,
        }),
      }),
    );

    const dismissAll = await request(app)
      .post('/api/streaming/notifications/dismiss')
      .send({});
    expect(dismissAll.status).toBe(200);
    expect(dismissAll.body).toEqual({ dismissedCount: 1 });

    const invalid = await request(app)
      .post('/api/streaming/notifications/dismiss')
      .send({ titleIds: ['not-a-uuid'] });
    expect(invalid.status).toBe(400);
  });
});
