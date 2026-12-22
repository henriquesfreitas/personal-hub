import express, { Router, type Request, type Response } from 'express';
import type { Prisma, PrismaClient } from '../generated/prisma/client.js';
import { prisma as defaultPrisma } from '../lib/prisma-client.js';
import {
  importWatchlistCsvSchema,
  listStreamingTitlesQuerySchema,
  triggerStreamingSyncSchema,
  updateStreamingConfigSchema,
  updateStreamingTitleSchema,
} from '../validators/streaming-validator.js';
import {
  ImdbCsvValidationError,
  validateImdbWatchlistUrl,
} from '../services/streaming/imdb-watchlist-service.js';
import {
  ensureStreamingConfig,
  importImdbWatchlistCsv,
  recoverStaleRunningRuns,
  reserveStreamingSyncRun,
  runStreamingSync,
  StreamingSyncAlreadyRunningError,
  type ImportImdbWatchlistCsvOptions,
  type RunStreamingSyncOptions,
} from '../services/streaming/streaming-sync-service.js';

export interface StreamingRouterDeps {
  db?: PrismaClient;
  executeSync?: (db: PrismaClient, options: RunStreamingSyncOptions) => Promise<unknown>;
  importCsv?: (
    db: PrismaClient,
    csvText: string,
    options?: ImportImdbWatchlistCsvOptions,
  ) => Promise<unknown>;
}

function serializeTitle(row: {
  id: string;
  imdbId: string | null;
  justwatchId: string | null;
  title: string;
  originalTitle: string | null;
  mediaType: string;
  releaseYear: number | null;
  imdbRating: unknown;
  imdbVotes: number | null;
  runtimeMinutes: number | null;
  genres: string[];
  synopsis: string | null;
  posterUrl: string | null;
  imdbUrl: string | null;
  justwatchUrl: string | null;
  platforms: string[];
  hboMaxUrl: string | null;
  globoplayUrl: string | null;
  inWatchlist: boolean;
  watchlistPosition: number | null;
  watchlistAddedAt: Date | null;
  watchlistAvailableNotifiedAt: Date | null;
  isViewed: boolean;
  viewedAt: Date | null;
  notes: string | null;
  catalogFirstSeenAt: Date | null;
  catalogLastSeenAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    ...row,
    imdbRating:
      row.imdbRating === null || row.imdbRating === undefined ? null : Number(row.imdbRating),
  };
}

function serializeConfig(config: {
  id: string;
  imdbWatchlistUrl: string;
  watchlistAutoSyncEnabled: boolean;
  minImdbRating: unknown;
  lastWatchlistSyncAt: Date | null;
  lastWatchlistSyncSource: string | null;
  lastWatchlistSyncStatus: string | null;
  lastWatchlistSyncError: string | null;
  updatedAt: Date;
}) {
  return {
    ...config,
    minImdbRating: Number(config.minImdbRating),
  };
}

function buildOrderBy(
  sortBy: 'RATING_DESC' | 'VOTES_DESC' | 'YEAR_DESC' | 'TITLE_ASC' | 'WATCHLIST_POS',
): Prisma.StreamingTitleOrderByWithRelationInput[] {
  switch (sortBy) {
    case 'VOTES_DESC':
      return [{ imdbVotes: { sort: 'desc', nulls: 'last' } }, { imdbRating: { sort: 'desc', nulls: 'last' } }, { title: 'asc' }];
    case 'YEAR_DESC':
      return [{ releaseYear: { sort: 'desc', nulls: 'last' } }, { imdbRating: { sort: 'desc', nulls: 'last' } }, { title: 'asc' }];
    case 'TITLE_ASC':
      return [{ title: 'asc' }];
    case 'WATCHLIST_POS':
      return [{ watchlistPosition: { sort: 'asc', nulls: 'last' } }, { imdbRating: { sort: 'desc', nulls: 'last' } }, { title: 'asc' }];
    case 'RATING_DESC':
    default:
      return [{ imdbRating: { sort: 'desc', nulls: 'last' } }, { imdbVotes: { sort: 'desc', nulls: 'last' } }, { title: 'asc' }];
  }
}

export function createStreamingRouter(deps: StreamingRouterDeps = {}): Router {
  const db = deps.db ?? defaultPrisma;
  const executeSync = deps.executeSync ?? runStreamingSync;
  const importCsv = deps.importCsv ?? importImdbWatchlistCsv;
  const router = Router();

  /** GET /api/streaming/titles — filtered, sorted, paginated titles + counts, genres, config, activeRun. */
  router.get('/streaming/titles', async (req: Request, res: Response) => {
    const parsedQuery = listStreamingTitlesQuerySchema.safeParse(req.query);
    if (!parsedQuery.success) {
      res.status(400).json({ error: 'Invalid query parameters', details: parsedQuery.error.issues });
      return;
    }

    const {
      view,
      platform,
      mediaType,
      viewed,
      watchlistOnly,
      availableOnly,
      minRating,
      minVotes,
      genre,
      search,
      sortBy,
      page,
      pageSize,
    } = parsedQuery.data;

    await recoverStaleRunningRuns(db);
    const config = await ensureStreamingConfig(db);
    const configMinRating = Number(config.minImdbRating);

    const where: Prisma.StreamingTitleWhereInput = {};
    if (view === 'CATALOG') {
      where.platforms = platform === 'ALL' ? { isEmpty: false } : { has: platform };
      where.imdbRating = { gte: minRating ?? configMinRating };
      if (watchlistOnly) {
        where.inWatchlist = true;
      }
    } else {
      where.inWatchlist = true;
      if (platform !== 'ALL') {
        where.platforms = { has: platform };
      } else if (availableOnly) {
        where.platforms = { isEmpty: false };
      }
      if (minRating !== undefined) {
        where.imdbRating = { gte: minRating };
      }
    }

    if (mediaType !== 'ALL') {
      where.mediaType = mediaType;
    }

    if (viewed === 'UNVIEWED') {
      where.isViewed = false;
    } else if (viewed === 'VIEWED') {
      where.isViewed = true;
    }

    if (minVotes !== undefined && minVotes > 0) {
      where.imdbVotes = { gte: minVotes };
    }

    if (genre && genre !== 'ALL') {
      where.genres = { has: genre };
    }

    if (search) {
      where.OR = [
        { title: { contains: search, mode: 'insensitive' } },
        { originalTitle: { contains: search, mode: 'insensitive' } },
        { imdbId: { contains: search, mode: 'insensitive' } },
        { notes: { contains: search, mode: 'insensitive' } },
      ];
    }

    const skip = (page - 1) * pageSize;

    const [items, total, summaryRows, activeRun] = await Promise.all([
      db.streamingTitle.findMany({
        where,
        orderBy: buildOrderBy(sortBy),
        skip,
        take: pageSize,
      }),
      db.streamingTitle.count({ where }),
      db.streamingTitle.findMany({
        select: {
          platforms: true,
          mediaType: true,
          imdbRating: true,
          inWatchlist: true,
          isViewed: true,
          genres: true,
        },
      }),
      db.streamingSyncRun.findFirst({
        where: { status: 'RUNNING' },
        orderBy: { startedAt: 'desc' },
        select: { id: true, status: true, trigger: true, startedAt: true },
      }),
    ]);

    const counts = {
      catalogTotal: 0,
      catalogUnviewed: 0,
      catalogViewed: 0,
      hboMaxCount: 0,
      globoplayCount: 0,
      watchlistTotal: 0,
      watchlistAvailable: 0,
      watchlistUnviewed: 0,
    };
    const genreSet = new Set<string>();

    for (const row of summaryRows) {
      const rating = row.imdbRating === null ? null : Number(row.imdbRating);
      const isCatalogItem = row.platforms.length > 0 && rating !== null && rating >= configMinRating;

      if (isCatalogItem) {
        counts.catalogTotal += 1;
        if (row.isViewed) counts.catalogViewed += 1;
        else counts.catalogUnviewed += 1;
        if (row.platforms.includes('HBO_MAX')) counts.hboMaxCount += 1;
        if (row.platforms.includes('GLOBOPLAY')) counts.globoplayCount += 1;
      }

      if (row.inWatchlist) {
        counts.watchlistTotal += 1;
        if (row.platforms.length > 0) counts.watchlistAvailable += 1;
        if (!row.isViewed) counts.watchlistUnviewed += 1;
      }

      for (const g of row.genres) {
        if (g.trim()) genreSet.add(g.trim());
      }
    }

    const availableGenres = Array.from(genreSet).sort((a, b) => a.localeCompare(b));

    res.json({
      items: items.map(serializeTitle),
      pagination: {
        page,
        pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
      },
      counts,
      availableGenres,
      config: serializeConfig(config),
      activeRun,
    });
  });

  /** PATCH /api/streaming/titles/:id — toggle isViewed (maintaining viewedAt) and/or update notes. */
  router.patch('/streaming/titles/:id', async (req: Request, res: Response) => {
    const parsedBody = updateStreamingTitleSchema.safeParse(req.body);
    if (!parsedBody.success) {
      res.status(400).json({ error: 'Validation failed', details: parsedBody.error.issues });
      return;
    }

    const id = req.params['id'] as string;
    const existing = await db.streamingTitle.findUnique({
      where: { id },
      select: { id: true, isViewed: true, viewedAt: true },
    });

    if (!existing) {
      res.status(404).json({ error: 'Streaming title not found' });
      return;
    }

    const data: Prisma.StreamingTitleUpdateInput = {};
    if (parsedBody.data.isViewed !== undefined) {
      data.isViewed = parsedBody.data.isViewed;
      if (parsedBody.data.isViewed) {
        data.viewedAt = existing.viewedAt ?? new Date();
      } else {
        data.viewedAt = null;
      }
    }
    if (parsedBody.data.notes !== undefined) {
      data.notes =
        parsedBody.data.notes && parsedBody.data.notes.length > 0
          ? parsedBody.data.notes
          : null;
    }

    const updated = await db.streamingTitle.update({
      where: { id },
      data,
    });

    res.json(serializeTitle(updated));
  });

  /** GET /api/streaming/config — returns current watchlist URL, auto-sync flag, and rating threshold. */
  router.get('/streaming/config', async (_req: Request, res: Response) => {
    const config = await ensureStreamingConfig(db);
    res.json(serializeConfig(config));
  });

  /** PUT /api/streaming/config — updates watchlist URL, auto-sync toggle, or minimum IMDb rating. */
  router.put('/streaming/config', async (req: Request, res: Response) => {
    const parsedBody = updateStreamingConfigSchema.safeParse(req.body);
    if (!parsedBody.success) {
      res.status(400).json({ error: 'Validation failed', details: parsedBody.error.issues });
      return;
    }

    await ensureStreamingConfig(db);
    const data: Prisma.StreamingConfigUpdateInput = {};
    if (parsedBody.data.imdbWatchlistUrl !== undefined) {
      data.imdbWatchlistUrl = validateImdbWatchlistUrl(parsedBody.data.imdbWatchlistUrl).toString();
    }
    if (parsedBody.data.watchlistAutoSyncEnabled !== undefined) {
      data.watchlistAutoSyncEnabled = parsedBody.data.watchlistAutoSyncEnabled;
    }
    if (parsedBody.data.minImdbRating !== undefined) {
      data.minImdbRating = parsedBody.data.minImdbRating;
    }

    const updated = await db.streamingConfig.update({
      where: { id: 'default' },
      data,
    });

    res.json(serializeConfig(updated));
  });

  /** POST /api/streaming/sync — triggers an async background sync (202 Accepted; 409 if running). */
  router.post('/streaming/sync', async (req: Request, res: Response) => {
    const parsedBody = triggerStreamingSyncSchema.safeParse(req.body);
    if (!parsedBody.success) {
      res.status(400).json({ error: 'Invalid sync payload', details: parsedBody.error.issues });
      return;
    }

    try {
      const reserved = await reserveStreamingSyncRun(db, 'MANUAL_UI');
      const scope = parsedBody.data.scope;

      void executeSync(db, {
        trigger: 'MANUAL_UI',
        scope,
        existingRunId: reserved.id,
        notifyTelegram: false,
        allowEmailFallback: false,
      }).catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`[streaming] Manual sync run ${reserved.id} failed: ${message}`);
      });

      res.status(202).json({
        run: {
          id: reserved.id,
          status: 'RUNNING',
          trigger: 'MANUAL_UI',
          startedAt: reserved.startedAt,
        },
      });
    } catch (error: unknown) {
      if (error instanceof StreamingSyncAlreadyRunningError) {
        res.status(409).json({
          error: error.message,
          activeRunId: error.activeRunId,
        });
        return;
      }
      throw error;
    }
  });

  /** GET /api/streaming/runs — returns the last 20 sync runs with per-source logs. */
  router.get('/streaming/runs', async (_req: Request, res: Response) => {
    await recoverStaleRunningRuns(db);

    const runs = await db.streamingSyncRun.findMany({
      orderBy: { startedAt: 'desc' },
      take: 20,
      include: {
        sourceLogs: {
          orderBy: { sourceKey: 'asc' },
        },
      },
    });

    res.json({ runs });
  });

  /** POST /api/streaming/watchlist/import-csv — parses and imports an IMDb Watchlist CSV export. */
  router.post(
    '/streaming/watchlist/import-csv',
    express.json({ limit: '6mb' }),
    async (req: Request, res: Response) => {
    const parsedBody = importWatchlistCsvSchema.safeParse(req.body);
    if (!parsedBody.success) {
      res.status(400).json({ error: 'Validation failed', details: parsedBody.error.issues });
      return;
    }

    try {
      const result = await importCsv(db, parsedBody.data.csvText, {
        lookupAvailability: parsedBody.data.lookupAvailability,
      });
      res.json(result);
    } catch (error: unknown) {
      if (error instanceof ImdbCsvValidationError) {
        res.status(400).json({ error: error.message });
        return;
      }
      throw error;
    }
    },
  );

  return router;
}
