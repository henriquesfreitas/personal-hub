import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { NotFoundError } from '../../lib/errors.js';
import type {
  ListStreamingTitlesQuery,
  UpdateStreamingConfigInput,
  UpdateStreamingTitleInput,
} from '../../validators/streaming-validator.js';
import { validateImdbWatchlistUrl } from './imdb-watchlist-service.js';
import { ensureStreamingConfig, recoverStaleRunningRuns } from './streaming-sync-service.js';

export interface SerializedStreamingTitle {
  id: string;
  imdbId: string | null;
  justwatchId: string | null;
  title: string;
  originalTitle: string | null;
  mediaType: string;
  releaseYear: number | null;
  imdbRating: number | null;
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

export interface SerializedStreamingConfig {
  id: string;
  imdbWatchlistUrl: string;
  watchlistAutoSyncEnabled: boolean;
  minImdbRating: number;
  lastWatchlistSyncAt: Date | null;
  lastWatchlistSyncSource: string | null;
  lastWatchlistSyncStatus: string | null;
  lastWatchlistSyncError: string | null;
  updatedAt: Date;
}

export interface StreamingTitlesCounts {
  catalogTotal: number;
  catalogUnviewed: number;
  catalogViewed: number;
  hboMaxCount: number;
  globoplayCount: number;
  watchlistTotal: number;
  watchlistAvailable: number;
  watchlistUnviewed: number;
}

export interface ListStreamingTitlesResult {
  items: SerializedStreamingTitle[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  counts: StreamingTitlesCounts;
  availableGenres: string[];
  unreadWatchlistNotifications: SerializedStreamingTitle[];
  config: SerializedStreamingConfig;
  activeRun: {
    id: string;
    status: string;
    trigger: string;
    startedAt: Date;
  } | null;
}

export interface StreamingService {
  listTitles(query: ListStreamingTitlesQuery): Promise<ListStreamingTitlesResult>;
  updateTitle(id: string, input: UpdateStreamingTitleInput): Promise<SerializedStreamingTitle>;
  dismissWatchlistNotifications(titleIds?: string[]): Promise<{ dismissedCount: number }>;
  getConfig(): Promise<SerializedStreamingConfig>;
  updateConfig(input: UpdateStreamingConfigInput): Promise<SerializedStreamingConfig>;
  listRuns(limit?: number): Promise<unknown[]>;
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
}): SerializedStreamingTitle {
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
}): SerializedStreamingConfig {
  return {
    ...config,
    minImdbRating: Number(config.minImdbRating),
  };
}

function buildOrderBy(
  sortBy: ListStreamingTitlesQuery['sortBy'],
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
 * Domain service encapsulating streaming catalog/watchlist queries, updates,
 * configuration management, and sync run listings.
 */
export function createStreamingService(db: PrismaClient): StreamingService {
  return {
    async listTitles(query: ListStreamingTitlesQuery): Promise<ListStreamingTitlesResult> {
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
      } = query;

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

      const [items, total, summaryRows, unreadNotificationRows, activeRun] = await Promise.all([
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
        db.streamingTitle.findMany({
          where: {
            inWatchlist: true,
            isViewed: false,
            platforms: { isEmpty: false },
            watchlistAvailableAt: { not: null },
            watchlistAvailableSeenAt: null,
          },
          orderBy: [
            { watchlistAvailableAt: 'desc' },
            { imdbRating: { sort: 'desc', nulls: 'last' } },
            { title: 'asc' },
          ],
          take: 50,
        }),
        db.streamingSyncRun.findFirst({
          where: { status: 'RUNNING' },
          orderBy: { startedAt: 'desc' },
          select: { id: true, status: true, trigger: true, startedAt: true },
        }),
      ]);

      const counts: StreamingTitlesCounts = {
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

      return {
        items: items.map(serializeTitle),
        pagination: {
          page,
          pageSize,
          total,
          totalPages: Math.max(1, Math.ceil(total / pageSize)),
        },
        counts,
        availableGenres,
        unreadWatchlistNotifications: unreadNotificationRows.map(serializeTitle),
        config: serializeConfig(config),
        activeRun,
      };
    },

    async updateTitle(id: string, input: UpdateStreamingTitleInput): Promise<SerializedStreamingTitle> {
      const existing = await db.streamingTitle.findUnique({
        where: { id },
        select: { id: true, isViewed: true, viewedAt: true, watchlistAvailableSeenAt: true },
      });

      if (!existing) {
        throw new NotFoundError('Streaming title not found');
      }

      const data: Prisma.StreamingTitleUpdateInput = {};
      if (input.isViewed !== undefined) {
        data.isViewed = input.isViewed;
        data.viewedAt = input.isViewed ? (existing.viewedAt ?? new Date()) : null;
        if (input.isViewed && !existing.watchlistAvailableSeenAt) {
          data.watchlistAvailableSeenAt = new Date();
        }
      }
      if (input.notes !== undefined) {
        data.notes = input.notes && input.notes.length > 0 ? input.notes : null;
      }

      const updated = await db.streamingTitle.update({ where: { id }, data });
      return serializeTitle(updated);
    },

    async dismissWatchlistNotifications(
      titleIds?: string[],
    ): Promise<{ dismissedCount: number }> {
      const now = new Date();
      const where: Prisma.StreamingTitleWhereInput = {
        inWatchlist: true,
        watchlistAvailableAt: { not: null },
        watchlistAvailableSeenAt: null,
        ...(titleIds && titleIds.length > 0 ? { id: { in: titleIds } } : {}),
      };

      const result = await db.streamingTitle.updateMany({
        where,
        data: { watchlistAvailableSeenAt: now },
      });

      return { dismissedCount: result.count };
    },

    async getConfig(): Promise<SerializedStreamingConfig> {
      const config = await ensureStreamingConfig(db);
      return serializeConfig(config);
    },

    async updateConfig(input: UpdateStreamingConfigInput): Promise<SerializedStreamingConfig> {
      await ensureStreamingConfig(db);
      const data: Prisma.StreamingConfigUpdateInput = {};
      if (input.imdbWatchlistUrl !== undefined) {
        data.imdbWatchlistUrl = validateImdbWatchlistUrl(input.imdbWatchlistUrl).toString();
      }
      if (input.watchlistAutoSyncEnabled !== undefined) {
        data.watchlistAutoSyncEnabled = input.watchlistAutoSyncEnabled;
      }
      if (input.minImdbRating !== undefined) {
        data.minImdbRating = input.minImdbRating;
      }

      const updated = await db.streamingConfig.update({
        where: { id: 'default' },
        data,
      });
      return serializeConfig(updated);
    },

    async listRuns(limit = 20): Promise<unknown[]> {
      await recoverStaleRunningRuns(db);
      return db.streamingSyncRun.findMany({
        orderBy: { startedAt: 'desc' },
        take: limit,
        include: {
          sourceLogs: {
            orderBy: { sourceKey: 'asc' },
          },
        },
      });
    },
  };
}
