import express, { Router, type Request, type Response } from 'express';
import type { Prisma, PrismaClient } from '../generated/prisma/client.js';
import { NotFoundError } from '../lib/errors.js';
import { prisma as defaultPrisma } from '../lib/prisma-client.js';
import { parseOrThrow, parseUuidParam } from '../lib/validation.js';
import {
  importWatchlistCsvSchema,
  listStreamingTitlesQuerySchema,
  triggerStreamingSyncSchema,
  updateStreamingConfigSchema,
  updateStreamingTitleSchema,
} from '../validators/streaming-validator.js';
import { validateImdbWatchlistUrl } from '../services/streaming/imdb-watchlist-service.js';
import {
  ensureStreamingConfig,
  importImdbWatchlistCsv,
  recoverStaleRunningRuns,
  reserveStreamingSyncRun,
  runStreamingSync,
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

/**
 * Streaming Catalog & IMDb Watchlist router mounted at `/api/streaming`
 * behind `requirePermission('ADMIN')`.
 */
export function createStreamingRouter(deps: StreamingRouterDeps = {}): Router {
  const db = deps.db ?? defaultPrisma;
  const executeSync = deps.executeSync ?? runStreamingSync;
  const importCsv = deps.importCsv ?? importImdbWatchlistCsv;
  const router = Router();

  router.get('/titles', async (req: Request, res: Response) => {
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
    } = parseOrThrow(listStreamingTitlesQuerySchema, req.query, 'Invalid query parameters');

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

  router.patch('/titles/:id', async (req: Request, res: Response) => {
    const id = parseUuidParam(req.params['id'], 'id');
    const body = parseOrThrow(updateStreamingTitleSchema, req.body);

    const existing = await db.streamingTitle.findUnique({
      where: { id },
      select: { id: true, isViewed: true, viewedAt: true },
    });

    if (!existing) {
      throw new NotFoundError('Streaming title not found');
    }

    const data: Prisma.StreamingTitleUpdateInput = {};
    if (body.isViewed !== undefined) {
      data.isViewed = body.isViewed;
      data.viewedAt = body.isViewed ? (existing.viewedAt ?? new Date()) : null;
    }
    if (body.notes !== undefined) {
      data.notes = body.notes && body.notes.length > 0 ? body.notes : null;
    }

    const updated = await db.streamingTitle.update({ where: { id }, data });
    res.json(serializeTitle(updated));
  });

  router.get('/config', async (_req: Request, res: Response) => {
    const config = await ensureStreamingConfig(db);
    res.json(serializeConfig(config));
  });

  router.put('/config', async (req: Request, res: Response) => {
    const body = parseOrThrow(updateStreamingConfigSchema, req.body);

    await ensureStreamingConfig(db);
    const data: Prisma.StreamingConfigUpdateInput = {};
    if (body.imdbWatchlistUrl !== undefined) {
      data.imdbWatchlistUrl = validateImdbWatchlistUrl(body.imdbWatchlistUrl).toString();
    }
    if (body.watchlistAutoSyncEnabled !== undefined) {
      data.watchlistAutoSyncEnabled = body.watchlistAutoSyncEnabled;
    }
    if (body.minImdbRating !== undefined) {
      data.minImdbRating = body.minImdbRating;
    }

    const updated = await db.streamingConfig.update({
      where: { id: 'default' },
      data,
    });
    res.json(serializeConfig(updated));
  });

  router.post('/sync', async (req: Request, res: Response) => {
    const body = parseOrThrow(triggerStreamingSyncSchema, req.body, 'Invalid sync payload');
    const reserved = await reserveStreamingSyncRun(db, 'MANUAL_UI');

    void executeSync(db, {
      trigger: 'MANUAL_UI',
      scope: body.scope,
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
  });

  router.get('/runs', async (_req: Request, res: Response) => {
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

  router.post(
    '/watchlist/import-csv',
    express.json({ limit: '6mb' }),
    async (req: Request, res: Response) => {
      const body = parseOrThrow(importWatchlistCsvSchema, req.body);
      const result = await importCsv(db, body.csvText, {
        lookupAvailability: body.lookupAvailability,
      });
      res.json(result);
    },
  );

  return router;
}
