import type {
  Prisma,
  PrismaClient,
  StreamingConfig,
  StreamingMediaType,
  StreamingPlatform,
  StreamingSyncStatus,
  StreamingSyncTrigger,
} from '../../generated/prisma/client.js';
import { ConflictError } from '../../lib/errors.js';
import { recoverStaleRuns, reserveSingleActiveRun } from '../../lib/sync-run.js';
import { toNumberOrNull } from '../../lib/text.js';
import {
  fetchJustWatchCatalogSlice,
  lookupWatchlistAvailability,
  resolveBrazilFlatratePackages,
  type JustWatchClientOptions,
  type JustWatchPackageMap,
  type LookupWatchlistAvailabilityOptions,
  type WatchlistAvailabilityCandidate,
} from './justwatch-client.js';
import {
  DEFAULT_IMDB_WATCHLIST_URL,
  fetchImdbWatchlist,
  parseImdbWatchlistCsv,
  type FetchImdbWatchlistOptions,
} from './imdb-watchlist-service.js';
import {
  deliverStreamingNotifications,
  isTelegramConfigured,
  type DeliverStreamingNotificationsOptions,
  type NotifiableWatchlistTitle,
} from './streaming-notification-service.js';
import { classifyStreamingMediaType } from './novela-classifier.js';
import type {
  CatalogSliceFetchResult,
  NormalizedCatalogTitle,
  StreamingSourceLogEntry,
  StreamingSyncRunSummary,
  StreamingSyncScope,
  WatchlistAvailabilityLookupResult,
  WatchlistCsvImportResult,
  WatchlistFetchResult,
} from './types.js';

const STALE_RUNNING_RUN_MS = 20 * 60 * 1_000;
const MAX_AVAILABILITY_LOOKUPS_PER_RUN = 25;

export class StreamingSyncAlreadyRunningError extends ConflictError {
  readonly activeRunId: string;

  constructor(activeRunId: string) {
    super('A streaming sync run is already in progress', { activeRunId });
    this.name = 'StreamingSyncAlreadyRunningError';
    this.activeRunId = activeRunId;
  }
}

interface MergedCatalogEntry {
  imdbId: string | null;
  justwatchId: string;
  title: string;
  originalTitle: string | null;
  mediaType: StreamingMediaType;
  releaseYear: number | null;
  imdbRating: number | null;
  imdbVotes: number | null;
  runtimeMinutes: number | null;
  genres: string[];
  synopsis: string | null;
  posterUrl: string | null;
  imdbUrl: string | null;
  justwatchUrl: string | null;
  platforms: Set<StreamingPlatform>;
  hboMaxUrl: string | null;
  globoplayUrl: string | null;
}

/** Ensures the singleton StreamingConfig row exists and returns it. */
export async function ensureStreamingConfig(db: PrismaClient): Promise<StreamingConfig> {
  return db.streamingConfig.upsert({
    where: { id: 'default' },
    create: {
      id: 'default',
      imdbWatchlistUrl: DEFAULT_IMDB_WATCHLIST_URL,
      watchlistAutoSyncEnabled: true,
      minImdbRating: 7.0,
    },
    update: {},
  });
}

/** Marks any RUNNING sync older than 20 minutes as FAILED (crash/restart recovery). */
export async function recoverStaleRunningRuns(
  db: PrismaClient,
  now: Date = new Date(),
): Promise<void> {
  await recoverStaleRuns(db.streamingSyncRun, STALE_RUNNING_RUN_MS, now);
}

/** Reserves a RUNNING StreamingSyncRun row, throwing if another run is active. */
export async function reserveStreamingSyncRun(
  db: PrismaClient,
  trigger: StreamingSyncTrigger,
  now: Date = new Date(),
): Promise<{ id: string; startedAt: Date }> {
  return reserveSingleActiveRun(
    db.streamingSyncRun as unknown as Parameters<typeof reserveSingleActiveRun>[0],
    {
      staleMs: STALE_RUNNING_RUN_MS,
      now,
      data: {
        trigger,
        status: 'RUNNING',
        startedAt: now,
      },
      createAlreadyRunningError: (activeRunId) => new StreamingSyncAlreadyRunningError(activeRunId),
    },
  );
}

function mergeCatalogEntries(items: readonly NormalizedCatalogTitle[]): MergedCatalogEntry[] {
  const byImdbId = new Map<string, MergedCatalogEntry>();
  const byJustWatchId = new Map<string, MergedCatalogEntry>();
  const mergedList: MergedCatalogEntry[] = [];

  for (const item of items) {
    let target =
      (item.imdbId ? byImdbId.get(item.imdbId) : undefined) ??
      byJustWatchId.get(item.justwatchId);

    if (!target) {
      target = {
        imdbId: item.imdbId,
        justwatchId: item.justwatchId,
        title: item.title,
        originalTitle: item.originalTitle,
        mediaType: item.mediaType,
        releaseYear: item.releaseYear,
        imdbRating: item.imdbRating,
        imdbVotes: item.imdbVotes,
        runtimeMinutes: item.runtimeMinutes,
        genres: [...item.genres],
        synopsis: item.synopsis,
        posterUrl: item.posterUrl,
        imdbUrl: item.imdbUrl,
        justwatchUrl: item.justwatchUrl,
        platforms: new Set<StreamingPlatform>(),
        hboMaxUrl: null,
        globoplayUrl: null,
      };
      mergedList.push(target);
    } else {
      if (item.mediaType === 'NOVELA' && target.mediaType === 'SERIES') {
        target.mediaType = 'NOVELA';
      }
      if (!target.imdbId && item.imdbId) target.imdbId = item.imdbId;
      if (!target.originalTitle && item.originalTitle) target.originalTitle = item.originalTitle;
      if (!target.releaseYear && item.releaseYear) target.releaseYear = item.releaseYear;
      if (item.imdbRating !== null && (target.imdbRating === null || item.imdbRating > target.imdbRating)) {
        target.imdbRating = item.imdbRating;
      }
      if (item.imdbVotes !== null && (target.imdbVotes === null || item.imdbVotes > target.imdbVotes)) {
        target.imdbVotes = item.imdbVotes;
      }
      if (!target.runtimeMinutes && item.runtimeMinutes) target.runtimeMinutes = item.runtimeMinutes;
      if (target.genres.length === 0 && item.genres.length > 0) target.genres = [...item.genres];
      if (!target.synopsis && item.synopsis) target.synopsis = item.synopsis;
      if (!target.posterUrl && item.posterUrl) target.posterUrl = item.posterUrl;
      if (!target.imdbUrl && item.imdbUrl) target.imdbUrl = item.imdbUrl;
      if (!target.justwatchUrl && item.justwatchUrl) target.justwatchUrl = item.justwatchUrl;
    }

    target.platforms.add(item.platform);
    if (item.platform === 'HBO_MAX' && item.platformUrl && !target.hboMaxUrl) {
      target.hboMaxUrl = item.platformUrl;
    }
    if (item.platform === 'GLOBOPLAY' && item.platformUrl && !target.globoplayUrl) {
      target.globoplayUrl = item.platformUrl;
    }

    if (target.imdbId) byImdbId.set(target.imdbId, target);
    byJustWatchId.set(target.justwatchId, target);
  }

  return mergedList;
}

function mergePlatforms(
  existing: readonly StreamingPlatform[],
  incoming: readonly StreamingPlatform[],
): StreamingPlatform[] {
  return Array.from(new Set([...existing, ...incoming]));
}

export type StreamingTelegramNotificationMode = 'NONE' | 'WATCHLIST_ONLY' | 'ALL';

export interface RunStreamingSyncOptions {
  trigger: StreamingSyncTrigger;
  scope?: StreamingSyncScope;
  existingRunId?: string;
  notifyTelegram?: boolean;
  notifyTelegramMode?: StreamingTelegramNotificationMode;
  allowEmailFallback?: boolean;
  now?: Date;
  fetchImpl?: typeof fetch;
  resolvePackagesImpl?: (fetchImpl?: typeof fetch) => Promise<JustWatchPackageMap>;
  fetchCatalogSliceImpl?: (
    platform: StreamingPlatform,
    mediaType: StreamingMediaType,
    packageShortNames: readonly string[],
    options: JustWatchClientOptions,
  ) => Promise<CatalogSliceFetchResult>;
  fetchWatchlistImpl?: (
    url: string,
    options: FetchImdbWatchlistOptions,
  ) => Promise<WatchlistFetchResult>;
  lookupAvailabilityImpl?: (
    candidates: readonly WatchlistAvailabilityCandidate[],
    packageMap: Pick<JustWatchPackageMap, 'HBO_MAX' | 'GLOBOPLAY'>,
    options: LookupWatchlistAvailabilityOptions,
  ) => Promise<{
    matches: WatchlistAvailabilityLookupResult[];
    checkedCount: number;
    errorMessage: string | null;
  }>;
  notificationOptions?: DeliverStreamingNotificationsOptions;
  pageDelayMs?: number;
}

/**
 * Executes a full or scoped streaming catalog + IMDb watchlist sync:
 * - Resolves BR FLATRATE packages dynamically
 * - Fetches HBO Max & Globoplay (Movies & Series) slices
 * - Optionally fetches the configured public IMDb Watchlist (respecting WAF blocks without bypass)
 * - Safely preserves user state (isViewed, viewedAt, notes, watchlistAvailableNotifiedAt)
 * - Only prunes platform/watchlist flags when their authoritative source succeeded cleanly
 * - Delivers smart Telegram notifications only for newly available unviewed watchlist titles or PARTIAL/FAILED runs
 */
export async function runStreamingSync(
  db: PrismaClient,
  options: RunStreamingSyncOptions,
): Promise<StreamingSyncRunSummary> {
  const now = options.now ?? new Date();
  const scope = options.scope ?? 'ALL';

  let runId = options.existingRunId;
  if (!runId) {
    const reserved = await reserveStreamingSyncRun(db, options.trigger, now);
    runId = reserved.id;
  }

  const limitations: string[] = [];
  const sourceLogs: StreamingSourceLogEntry[] = [];

  try {
    const config = await ensureStreamingConfig(db);
    const minImdbRating = toNumberOrNull(config.minImdbRating) ?? 7.0;

    const runCatalog = scope === 'ALL' || scope === 'CATALOG';
    const shouldSkipScheduledWatchlist =
      options.trigger === 'SCHEDULED' && !config.watchlistAutoSyncEnabled;
    const runWatchlist =
      (scope === 'ALL' || scope === 'WATCHLIST') && !shouldSkipScheduledWatchlist;

    const resolvePackagesFn = options.resolvePackagesImpl ?? resolveBrazilFlatratePackages;
    const fetchSliceFn = options.fetchCatalogSliceImpl ?? fetchJustWatchCatalogSlice;
    const fetchWatchlistFn = options.fetchWatchlistImpl ?? fetchImdbWatchlist;
    const lookupFn = options.lookupAvailabilityImpl ?? lookupWatchlistAvailability;

    let packageMap: JustWatchPackageMap | null = null;
    const sliceResults: CatalogSliceFetchResult[] = [];
    let catalogTitlesFetchedCount = 0;
    let newCatalogTitlesCount = 0;

    if (runCatalog) {
      packageMap = await resolvePackagesFn(options.fetchImpl);
      if (packageMap.warningMessage) {
        limitations.push(packageMap.warningMessage);
      }

      const sliceSpecs: Array<{ platform: StreamingPlatform; mediaType: StreamingMediaType }> = [
        { platform: 'HBO_MAX', mediaType: 'MOVIE' },
        { platform: 'HBO_MAX', mediaType: 'SERIES' },
        { platform: 'GLOBOPLAY', mediaType: 'MOVIE' },
        { platform: 'GLOBOPLAY', mediaType: 'SERIES' },
      ];

      for (const spec of sliceSpecs) {
        const shortNames = packageMap[spec.platform];
        const result = await fetchSliceFn(spec.platform, spec.mediaType, shortNames, {
          ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
          ...(options.pageDelayMs !== undefined ? { pageDelayMs: options.pageDelayMs } : {}),
          minImdbRating,
        });
        sliceResults.push(result);
        sourceLogs.push(result.sourceLog);
        catalogTitlesFetchedCount += result.items.length;

        if (result.sourceLog.status === 'ERROR' && result.sourceLog.errorMessage) {
          limitations.push(`${result.sourceLog.sourceName}: ${result.sourceLog.errorMessage}`);
        } else if (result.sourceLog.status === 'WARNING' && result.sourceLog.warningMessage) {
          limitations.push(`${result.sourceLog.sourceName}: ${result.sourceLog.warningMessage}`);
        }
      }
    }

    let watchlistResult: WatchlistFetchResult | null = null;
    let watchlistTitlesFetchedCount = 0;

    if (runWatchlist) {
      watchlistResult = await fetchWatchlistFn(config.imdbWatchlistUrl, {
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      });
      sourceLogs.push(watchlistResult.sourceLog);
      watchlistTitlesFetchedCount = watchlistResult.items.length;

      if (
        (watchlistResult.sourceLog.status === 'ERROR' ||
          watchlistResult.sourceLog.status === 'BLOCKED') &&
        watchlistResult.sourceLog.errorMessage
      ) {
        limitations.push(
          `${watchlistResult.sourceLog.sourceName}: ${watchlistResult.sourceLog.errorMessage}`,
        );
      } else if (
        watchlistResult.sourceLog.status === 'WARNING' &&
        watchlistResult.sourceLog.warningMessage
      ) {
        limitations.push(
          `${watchlistResult.sourceLog.sourceName}: ${watchlistResult.sourceLog.warningMessage}`,
        );
      }

      await db.streamingConfig.update({
        where: { id: 'default' },
        data: {
          lastWatchlistSyncAt: now,
          lastWatchlistSyncSource: 'URL',
          lastWatchlistSyncStatus: watchlistResult.sourceLog.status,
          lastWatchlistSyncError:
            watchlistResult.sourceLog.errorMessage ??
            watchlistResult.sourceLog.warningMessage ??
            null,
        },
      });
    }

    // Persist per-source logs
    if (sourceLogs.length > 0) {
      await db.streamingSyncSourceLog.createMany({
        data: sourceLogs.map((log) => ({
          runId,
          sourceKey: log.sourceKey,
          sourceName: log.sourceName,
          status: log.status,
          httpStatus: log.httpStatus,
          itemsFetched: log.itemsFetched,
          itemsMatched: log.itemsMatched,
          durationMs: log.durationMs,
          warningMessage: log.warningMessage,
          errorMessage: log.errorMessage,
        })),
      });
    }

    // Load current titles once for deduplication, partial-failure-safe pruning, and state preservation.
    const existingRows = await db.streamingTitle.findMany();
    const byId = new Map(existingRows.map((row) => [row.id, row]));
    const byImdbId = new Map<string, (typeof existingRows)[number]>();
    const byJustWatchId = new Map<string, (typeof existingRows)[number]>();

    for (const row of existingRows) {
      if (row.imdbId) byImdbId.set(row.imdbId, row);
      if (row.justwatchId) byJustWatchId.set(row.justwatchId, row);
    }

    const seenHboIds = new Set<string>();
    const seenGloboIds = new Set<string>();
    const seenWatchlistRowIds = new Set<string>();

    // Upsert catalog titles
    if (runCatalog) {
      const mergedCatalog = mergeCatalogEntries(sliceResults.flatMap((s) => s.items));

      for (const entry of mergedCatalog) {
        const existing =
          (entry.imdbId ? byImdbId.get(entry.imdbId) : undefined) ??
          byJustWatchId.get(entry.justwatchId);

        if (!existing) {
          const created = await db.streamingTitle.create({
            data: {
              imdbId: entry.imdbId,
              justwatchId: entry.justwatchId,
              title: entry.title,
              originalTitle: entry.originalTitle,
              mediaType: entry.mediaType,
              releaseYear: entry.releaseYear,
              imdbRating: entry.imdbRating,
              imdbVotes: entry.imdbVotes,
              runtimeMinutes: entry.runtimeMinutes,
              genres: entry.genres,
              synopsis: entry.synopsis,
              posterUrl: entry.posterUrl,
              imdbUrl: entry.imdbUrl,
              justwatchUrl: entry.justwatchUrl,
              platforms: Array.from(entry.platforms),
              hboMaxUrl: entry.hboMaxUrl,
              globoplayUrl: entry.globoplayUrl,
              catalogFirstSeenAt: now,
              catalogLastSeenAt: now,
            },
          });
          byId.set(created.id, created);
          if (created.imdbId) byImdbId.set(created.imdbId, created);
          if (created.justwatchId) byJustWatchId.set(created.justwatchId, created);
          if (entry.platforms.has('HBO_MAX')) seenHboIds.add(created.id);
          if (entry.platforms.has('GLOBOPLAY')) seenGloboIds.add(created.id);
          newCatalogTitlesCount += 1;
          continue;
        }

        const mergedPlatforms = mergePlatforms(existing.platforms, Array.from(entry.platforms));
        const resolvedMediaType = classifyStreamingMediaType({
          baseMediaType: entry.mediaType,
          title: entry.title,
          originalTitle: entry.originalTitle ?? existing.originalTitle,
          genres: entry.genres.length > 0 ? entry.genres : existing.genres,
          synopsis: entry.synopsis ?? existing.synopsis,
          platformUrl: entry.globoplayUrl ?? existing.globoplayUrl ?? entry.hboMaxUrl ?? existing.hboMaxUrl,
          justwatchUrl: entry.justwatchUrl ?? existing.justwatchUrl,
          platforms: mergedPlatforms,
        });
        const canSetImdbId =
          entry.imdbId !== null &&
          !existing.imdbId &&
          !byImdbId.has(entry.imdbId);
        const canSetJustWatchId =
          !existing.justwatchId &&
          !byJustWatchId.has(entry.justwatchId);

        const updateData: Prisma.StreamingTitleUpdateInput = {
          title: entry.title,
          originalTitle: entry.originalTitle ?? existing.originalTitle,
          mediaType: resolvedMediaType,
          releaseYear: entry.releaseYear ?? existing.releaseYear,
          imdbRating: entry.imdbRating ?? existing.imdbRating,
          imdbVotes: entry.imdbVotes ?? existing.imdbVotes,
          runtimeMinutes: entry.runtimeMinutes ?? existing.runtimeMinutes,
          genres: entry.genres.length > 0 ? entry.genres : existing.genres,
          synopsis: entry.synopsis ?? existing.synopsis,
          posterUrl: entry.posterUrl ?? existing.posterUrl,
          imdbUrl: entry.imdbUrl ?? existing.imdbUrl,
          justwatchUrl: entry.justwatchUrl ?? existing.justwatchUrl,
          platforms: mergedPlatforms,
          hboMaxUrl: entry.hboMaxUrl ?? existing.hboMaxUrl,
          globoplayUrl: entry.globoplayUrl ?? existing.globoplayUrl,
          catalogFirstSeenAt: existing.catalogFirstSeenAt ?? now,
          catalogLastSeenAt: now,
        };

        if (canSetImdbId) updateData.imdbId = entry.imdbId;
        if (canSetJustWatchId) updateData.justwatchId = entry.justwatchId;
        if (!existing.catalogFirstSeenAt) newCatalogTitlesCount += 1;

        const updated = await db.streamingTitle.update({
          where: { id: existing.id },
          data: updateData,
        });
        byId.set(updated.id, updated);
        if (updated.imdbId) byImdbId.set(updated.imdbId, updated);
        if (updated.justwatchId) byJustWatchId.set(updated.justwatchId, updated);
        if (entry.platforms.has('HBO_MAX')) seenHboIds.add(updated.id);
        if (entry.platforms.has('GLOBOPLAY')) seenGloboIds.add(updated.id);
      }

      // Partial-failure-safe pruning: only remove a platform flag when BOTH movie & series slices succeeded cleanly.
      const isSliceOk = (platform: StreamingPlatform, mediaType: StreamingMediaType): boolean =>
        sliceResults.some(
          (slice) =>
            slice.platform === platform &&
            slice.mediaType === mediaType &&
            slice.sourceLog.status === 'OK',
        );

      const hboClean = isSliceOk('HBO_MAX', 'MOVIE') && isSliceOk('HBO_MAX', 'SERIES');
      const globoClean = isSliceOk('GLOBOPLAY', 'MOVIE') && isSliceOk('GLOBOPLAY', 'SERIES');

      for (const row of byId.values()) {
        const rating = toNumberOrNull(row.imdbRating);
        const qualifiesForCatalogPrune = rating !== null && rating >= minImdbRating;
        if (!qualifiesForCatalogPrune) continue;

        let nextPlatforms = [...row.platforms];
        let nextHboUrl = row.hboMaxUrl;
        let nextGloboUrl = row.globoplayUrl;
        let changed = false;

        if (hboClean && nextPlatforms.includes('HBO_MAX') && !seenHboIds.has(row.id)) {
          nextPlatforms = nextPlatforms.filter((p) => p !== 'HBO_MAX');
          nextHboUrl = null;
          changed = true;
        }
        if (globoClean && nextPlatforms.includes('GLOBOPLAY') && !seenGloboIds.has(row.id)) {
          nextPlatforms = nextPlatforms.filter((p) => p !== 'GLOBOPLAY');
          nextGloboUrl = null;
          changed = true;
        }

        if (changed) {
          const leftAllPlatforms = nextPlatforms.length === 0;
          const updated = await db.streamingTitle.update({
            where: { id: row.id },
            data: {
              platforms: nextPlatforms,
              hboMaxUrl: nextHboUrl,
              globoplayUrl: nextGloboUrl,
              // Reset availability notification markers when a title cleanly leaves all tracked platforms
              // so a future return to HBO Max or Globoplay triggers a fresh Telegram + in-app alert.
              ...(leftAllPlatforms
                ? {
                    watchlistAvailableAt: null,
                    watchlistAvailableNotifiedAt: null,
                    watchlistAvailableSeenAt: null,
                  }
                : {}),
            },
          });
          byId.set(updated.id, updated);
        }
      }
    }

    // Upsert watchlist items when watchlist URL sync returned items
    if (runWatchlist && watchlistResult && watchlistResult.items.length > 0) {
      for (const item of watchlistResult.items) {
        const existing = byImdbId.get(item.imdbId);
        if (!existing) {
          const created = await db.streamingTitle.create({
            data: {
              imdbId: item.imdbId,
              title: item.title,
              originalTitle: item.originalTitle,
              mediaType: item.mediaType,
              releaseYear: item.releaseYear,
              imdbRating: item.imdbRating,
              imdbVotes: item.imdbVotes,
              runtimeMinutes: item.runtimeMinutes,
              genres: item.genres,
              synopsis: item.synopsis,
              posterUrl: item.posterUrl,
              imdbUrl: item.imdbUrl,
              inWatchlist: true,
              watchlistPosition: item.watchlistPosition,
              watchlistAddedAt: item.watchlistAddedAt ?? now,
            },
          });
          byId.set(created.id, created);
          if (created.imdbId) byImdbId.set(created.imdbId, created);
          seenWatchlistRowIds.add(created.id);
          continue;
        }

        const updated = await db.streamingTitle.update({
          where: { id: existing.id },
          data: {
            title: existing.title || item.title,
            originalTitle: existing.originalTitle ?? item.originalTitle,
            releaseYear: existing.releaseYear ?? item.releaseYear,
            imdbRating: item.imdbRating ?? existing.imdbRating,
            imdbVotes: item.imdbVotes ?? existing.imdbVotes,
            runtimeMinutes: existing.runtimeMinutes ?? item.runtimeMinutes,
            genres: existing.genres.length > 0 ? existing.genres : item.genres,
            synopsis: existing.synopsis ?? item.synopsis,
            posterUrl: existing.posterUrl ?? item.posterUrl,
            imdbUrl: item.imdbUrl,
            inWatchlist: true,
            watchlistPosition: item.watchlistPosition,
            watchlistAddedAt: existing.watchlistAddedAt ?? item.watchlistAddedAt ?? now,
          },
        });
        byId.set(updated.id, updated);
        if (updated.imdbId) byImdbId.set(updated.imdbId, updated);
        seenWatchlistRowIds.add(updated.id);
      }

      // Prune removed watchlist titles ONLY when watchlist fetch succeeded cleanly (OK).
      if (watchlistResult.sourceLog.status === 'OK') {
        const idsToRemove = Array.from(byId.values())
          .filter((row) => row.inWatchlist && !seenWatchlistRowIds.has(row.id))
          .map((row) => row.id);
        if (idsToRemove.length > 0) {
          await db.streamingTitle.updateMany({
            where: { id: { in: idsToRemove } },
            data: {
              inWatchlist: false,
              watchlistPosition: null,
              watchlistAddedAt: null,
            },
          });
          for (const id of idsToRemove) {
            const row = byId.get(id);
            if (row) byId.set(id, { ...row, inWatchlist: false, watchlistPosition: null, watchlistAddedAt: null });
          }
        }
      }
    }

    // Bounded JustWatch availability check for unmatched watchlist titles (e.g. IMDb < 7.0 or missing poster/offers).
    const unmatchedWatchlist = Array.from(byId.values()).filter(
      (row): row is (typeof existingRows)[number] & { imdbId: string } =>
        row.inWatchlist && row.imdbId !== null && row.platforms.length === 0,
    );
    if (unmatchedWatchlist.length > 0 && (runCatalog || (runWatchlist && watchlistResult?.items.length))) {
      const effectivePackageMap = packageMap ?? (await resolvePackagesFn(options.fetchImpl));
      const candidates: WatchlistAvailabilityCandidate[] = unmatchedWatchlist.map((row) => ({
        imdbId: row.imdbId,
        title: row.title,
        originalTitle: row.originalTitle,
      }));
      const lookupResult = await lookupFn(candidates, effectivePackageMap, {
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        ...(options.pageDelayMs !== undefined ? { pageDelayMs: options.pageDelayMs } : {}),
        maxLookups: MAX_AVAILABILITY_LOOKUPS_PER_RUN,
      });

      if (lookupResult.errorMessage) {
        limitations.push(`Watchlist streaming availability lookup: ${lookupResult.errorMessage}`);
      }

      for (const match of lookupResult.matches) {
        const row = byImdbId.get(match.imdbId);
        if (!row) continue;

        const canSetJw =
          match.justwatchId !== null &&
          !row.justwatchId &&
          !byJustWatchId.has(match.justwatchId);
        const nextPlatforms = mergePlatforms(row.platforms, match.platforms);
        const resolvedMediaType = classifyStreamingMediaType({
          baseMediaType: row.mediaType,
          title: row.title,
          originalTitle: row.originalTitle,
          genres: row.genres,
          synopsis: row.synopsis ?? match.synopsis,
          platformUrl: match.globoplayUrl ?? row.globoplayUrl ?? match.hboMaxUrl ?? row.hboMaxUrl,
          justwatchUrl: row.justwatchUrl ?? match.justwatchUrl,
          platforms: nextPlatforms,
        });
        const updated = await db.streamingTitle.update({
          where: { id: row.id },
          data: {
            ...(canSetJw ? { justwatchId: match.justwatchId } : {}),
            mediaType: resolvedMediaType,
            justwatchUrl: row.justwatchUrl ?? match.justwatchUrl,
            posterUrl: row.posterUrl ?? match.posterUrl,
            synopsis: row.synopsis ?? match.synopsis,
            imdbRating: match.imdbRating ?? row.imdbRating,
            imdbVotes: match.imdbVotes ?? row.imdbVotes,
            platforms: nextPlatforms,
            hboMaxUrl: match.hboMaxUrl ?? row.hboMaxUrl,
            globoplayUrl: match.globoplayUrl ?? row.globoplayUrl,
          },
        });
        byId.set(updated.id, updated);
        if (updated.justwatchId) byJustWatchId.set(updated.justwatchId, updated);
      }
    }

    const sourcesCheckedCount = sourceLogs.length;
    const sourcesSucceededCount = sourceLogs.filter((s) => s.status === 'OK').length;
    const hasIssues = sourceLogs.some((s) => s.status !== 'OK') || limitations.length > 0;
    const allFailed =
      sourcesCheckedCount > 0 &&
      sourceLogs.every((s) => s.status === 'ERROR' || s.status === 'BLOCKED');

    let finalStatus: StreamingSyncStatus;
    let runErrorMessage: string | null = null;
    if (allFailed) {
      finalStatus = 'FAILED';
      runErrorMessage = 'All checked streaming sources failed or were blocked.';
    } else if (hasIssues) {
      finalStatus = 'PARTIAL';
    } else {
      finalStatus = 'SUCCESS';
    }

    // Stamp in-app availability detection timestamp for newly available unviewed watchlist titles
    // independently of Telegram delivery so the Streaming module always surfaces them.
    const newlyDetectedRows = await db.streamingTitle.findMany({
      where: {
        inWatchlist: true,
        isViewed: false,
        watchlistAvailableAt: null,
        platforms: { isEmpty: false },
      },
      select: { id: true },
    });

    if (newlyDetectedRows.length > 0) {
      await db.streamingTitle.updateMany({
        where: { id: { in: newlyDetectedRows.map((row) => row.id) } },
        data: {
          watchlistAvailableAt: now,
          watchlistAvailableSeenAt: null,
        },
      });
    }

    // Identify newly available unviewed watchlist titles that haven't been Telegram-notified yet.
    const newlyAvailableRows = await db.streamingTitle.findMany({
      where: {
        inWatchlist: true,
        isViewed: false,
        watchlistAvailableNotifiedAt: null,
        platforms: { isEmpty: false },
      },
      orderBy: [{ imdbRating: 'desc' }, { title: 'asc' }],
    });

    const newlyAvailableWatchlist: NotifiableWatchlistTitle[] = newlyAvailableRows.map((row) => ({
      id: row.id,
      title: row.title,
      mediaType: row.mediaType,
      imdbRating: toNumberOrNull(row.imdbRating),
      platforms: row.platforms,
      hboMaxUrl: row.hboMaxUrl,
      globoplayUrl: row.globoplayUrl,
      imdbUrl: row.imdbUrl,
    }));

    const telegramMode: StreamingTelegramNotificationMode =
      options.notifyTelegramMode ?? (options.notifyTelegram ? 'ALL' : 'NONE');

    let telegramNotified = false;
    let telegramError: string | null = null;

    if (telegramMode === 'ALL') {
      const delivery = await deliverStreamingNotifications(
        {
          runStatus: finalStatus,
          newlyAvailableWatchlist,
          limitations,
          errorMessage: runErrorMessage,
          checkedAt: now,
        },
        {
          ...options.notificationOptions,
          ...(options.allowEmailFallback !== undefined
            ? { allowEmailFallback: options.allowEmailFallback }
            : {}),
        },
      );
      telegramNotified = delivery.notified;
      telegramError = delivery.error;

      // Persist notification timestamps ONLY after delivery succeeds.
      if (delivery.notified && newlyAvailableWatchlist.length > 0) {
        await db.streamingTitle.updateMany({
          where: { id: { in: newlyAvailableWatchlist.map((item) => item.id) } },
          data: { watchlistAvailableNotifiedAt: now },
        });
      } else if (delivery.error) {
        limitations.push(`Telegram notification failed: ${delivery.error}`);
      }
    } else if (
      telegramMode === 'WATCHLIST_ONLY' &&
      newlyAvailableWatchlist.length > 0 &&
      isTelegramConfigured(options.notificationOptions)
    ) {
      const delivery = await deliverStreamingNotifications(
        {
          runStatus: 'SUCCESS',
          newlyAvailableWatchlist,
          limitations: [],
          errorMessage: null,
          checkedAt: now,
        },
        {
          ...options.notificationOptions,
          allowEmailFallback: false,
        },
      );
      telegramNotified = delivery.notified;
      telegramError = delivery.error;

      if (delivery.notified) {
        await db.streamingTitle.updateMany({
          where: { id: { in: newlyAvailableWatchlist.map((item) => item.id) } },
          data: { watchlistAvailableNotifiedAt: now },
        });
      }
    }

    await db.streamingSyncRun.update({
      where: { id: runId },
      data: {
        status: finalStatus,
        finishedAt: new Date(),
        sourcesCheckedCount,
        sourcesSucceededCount,
        catalogTitlesFetchedCount,
        watchlistTitlesFetchedCount,
        newCatalogTitlesCount,
        newWatchlistMatchesCount: newlyAvailableWatchlist.length,
        limitations,
        errorMessage: runErrorMessage,
        telegramNotified,
        telegramError,
      },
    });

    return {
      runId,
      status: finalStatus,
      sourcesCheckedCount,
      sourcesSucceededCount,
      catalogTitlesFetchedCount,
      watchlistTitlesFetchedCount,
      newCatalogTitlesCount,
      newWatchlistMatchesCount: newlyAvailableWatchlist.length,
      limitations,
      errorMessage: runErrorMessage,
      telegramNotified,
      telegramError,
    };
  } catch (error: unknown) {
    const errorMessage = (error instanceof Error ? error.message : String(error)).slice(0, 1000);
    let telegramNotified = false;
    let telegramError: string | null = null;

    const telegramMode: StreamingTelegramNotificationMode =
      options.notifyTelegramMode ?? (options.notifyTelegram ? 'ALL' : 'NONE');
    if (telegramMode === 'ALL') {
      const delivery = await deliverStreamingNotifications(
        {
          runStatus: 'FAILED',
          newlyAvailableWatchlist: [],
          limitations,
          errorMessage,
          checkedAt: now,
        },
        {
          ...options.notificationOptions,
          ...(options.allowEmailFallback !== undefined
            ? { allowEmailFallback: options.allowEmailFallback }
            : {}),
        },
      );
      telegramNotified = delivery.notified;
      telegramError = delivery.error;
    }

    await db.streamingSyncRun
      .update({
        where: { id: runId },
        data: {
          status: 'FAILED',
          finishedAt: new Date(),
          limitations,
          errorMessage,
          telegramNotified,
          telegramError,
        },
      })
      .catch(() => {
        // Preserve original error even if run persistence fails.
      });

    throw error;
  }
}

export interface ImportImdbWatchlistCsvOptions {
  now?: Date;
  lookupAvailability?: boolean;
  notifyTelegram?: boolean;
  notificationOptions?: DeliverStreamingNotificationsOptions;
  fetchImpl?: typeof fetch;
  resolvePackagesImpl?: (fetchImpl?: typeof fetch) => Promise<JustWatchPackageMap>;
  lookupAvailabilityImpl?: (
    candidates: readonly WatchlistAvailabilityCandidate[],
    packageMap: Pick<JustWatchPackageMap, 'HBO_MAX' | 'GLOBOPLAY'>,
    options: LookupWatchlistAvailabilityOptions,
  ) => Promise<{
    matches: WatchlistAvailabilityLookupResult[];
    checkedCount: number;
    errorMessage: string | null;
  }>;
  pageDelayMs?: number;
}

/**
 * Parses and imports an IMDb Watchlist CSV export authoritatively:
 * - Upserts all imported items by imdbId while preserving isViewed/viewedAt/notes/notifiedAt and platform links
 * - Prunes inWatchlist on items absent from the CSV
 * - Optionally queries JustWatch for unmatched watchlist items
 */
export async function importImdbWatchlistCsv(
  db: PrismaClient,
  csvText: string,
  options: ImportImdbWatchlistCsvOptions = {},
): Promise<WatchlistCsvImportResult> {
  const now = options.now ?? new Date();
  const parsedItems = parseImdbWatchlistCsv(csvText);
  const importedImdbIds = new Set(parsedItems.map((item) => item.imdbId));

  const existingRows = await db.streamingTitle.findMany();
  const byImdbId = new Map<string, (typeof existingRows)[number]>();
  const byJustWatchId = new Map<string, (typeof existingRows)[number]>();
  for (const row of existingRows) {
    if (row.imdbId) byImdbId.set(row.imdbId, row);
    if (row.justwatchId) byJustWatchId.set(row.justwatchId, row);
  }

  const importedRows: Array<(typeof existingRows)[number]> = [];

  for (const item of parsedItems) {
    const existing = byImdbId.get(item.imdbId);
    if (!existing) {
      const created = await db.streamingTitle.create({
        data: {
          imdbId: item.imdbId,
          title: item.title,
          originalTitle: item.originalTitle,
          mediaType: item.mediaType,
          releaseYear: item.releaseYear,
          imdbRating: item.imdbRating,
          imdbVotes: item.imdbVotes,
          runtimeMinutes: item.runtimeMinutes,
          genres: item.genres,
          synopsis: item.synopsis,
          imdbUrl: item.imdbUrl,
          inWatchlist: true,
          watchlistPosition: item.watchlistPosition,
          watchlistAddedAt: item.watchlistAddedAt ?? now,
        },
      });
      byImdbId.set(item.imdbId, created);
      importedRows.push(created);
      continue;
    }

    const updated = await db.streamingTitle.update({
      where: { id: existing.id },
      data: {
        title: existing.title || item.title,
        originalTitle: existing.originalTitle ?? item.originalTitle,
        releaseYear: existing.releaseYear ?? item.releaseYear,
        imdbRating: item.imdbRating ?? existing.imdbRating,
        imdbVotes: item.imdbVotes ?? existing.imdbVotes,
        runtimeMinutes: existing.runtimeMinutes ?? item.runtimeMinutes,
        genres: existing.genres.length > 0 ? existing.genres : item.genres,
        synopsis: existing.synopsis ?? item.synopsis,
        imdbUrl: item.imdbUrl,
        inWatchlist: true,
        watchlistPosition: item.watchlistPosition,
        watchlistAddedAt: existing.watchlistAddedAt ?? item.watchlistAddedAt ?? now,
      },
    });
    byImdbId.set(item.imdbId, updated);
    importedRows.push(updated);
  }

  const idsToUnflag = existingRows
    .filter((row) => row.inWatchlist && (!row.imdbId || !importedImdbIds.has(row.imdbId)))
    .map((row) => row.id);

  if (idsToUnflag.length > 0) {
    await db.streamingTitle.updateMany({
      where: { id: { in: idsToUnflag } },
      data: {
        inWatchlist: false,
        watchlistPosition: null,
        watchlistAddedAt: null,
      },
    });
  }

  let availabilityCheckedCount = 0;
  let availabilityLookupError: string | null = null;

  if (options.lookupAvailability !== false) {
    const unmatched = importedRows.filter(
      (row): row is (typeof existingRows)[number] & { imdbId: string } =>
        row.imdbId !== null && row.platforms.length === 0,
    );
    if (unmatched.length > 0) {
      const resolvePackagesFn = options.resolvePackagesImpl ?? resolveBrazilFlatratePackages;
      const lookupFn = options.lookupAvailabilityImpl ?? lookupWatchlistAvailability;
      const packageMap = await resolvePackagesFn(options.fetchImpl);

      const lookupResult = await lookupFn(
        unmatched.map((row) => ({
          imdbId: row.imdbId,
          title: row.title,
          originalTitle: row.originalTitle,
        })),
        packageMap,
        {
          ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
          ...(options.pageDelayMs !== undefined ? { pageDelayMs: options.pageDelayMs } : {}),
          maxLookups: MAX_AVAILABILITY_LOOKUPS_PER_RUN,
        },
      );

      availabilityCheckedCount = lookupResult.checkedCount;
      availabilityLookupError = lookupResult.errorMessage;

      for (const match of lookupResult.matches) {
        const idx = importedRows.findIndex((row) => row.imdbId === match.imdbId);
        if (idx === -1) continue;
        const row = importedRows[idx];
        if (!row) continue;
        const canSetJw =
          match.justwatchId !== null &&
          !row.justwatchId &&
          !byJustWatchId.has(match.justwatchId);

        const nextPlatforms = mergePlatforms(row.platforms, match.platforms);
        const resolvedMediaType = classifyStreamingMediaType({
          baseMediaType: row.mediaType,
          title: row.title,
          originalTitle: row.originalTitle,
          genres: row.genres,
          synopsis: row.synopsis ?? match.synopsis,
          platformUrl: match.globoplayUrl ?? row.globoplayUrl ?? match.hboMaxUrl ?? row.hboMaxUrl,
          justwatchUrl: row.justwatchUrl ?? match.justwatchUrl,
          platforms: nextPlatforms,
        });

        const updated = await db.streamingTitle.update({
          where: { id: row.id },
          data: {
            ...(canSetJw ? { justwatchId: match.justwatchId } : {}),
            mediaType: resolvedMediaType,
            justwatchUrl: row.justwatchUrl ?? match.justwatchUrl,
            posterUrl: row.posterUrl ?? match.posterUrl,
            synopsis: row.synopsis ?? match.synopsis,
            imdbRating: match.imdbRating ?? row.imdbRating,
            imdbVotes: match.imdbVotes ?? row.imdbVotes,
            platforms: nextPlatforms,
            hboMaxUrl: match.hboMaxUrl ?? row.hboMaxUrl,
            globoplayUrl: match.globoplayUrl ?? row.globoplayUrl,
          },
        });
        importedRows[idx] = updated;
        if (updated.justwatchId) byJustWatchId.set(updated.justwatchId, updated);
      }
    }
  }

  await ensureStreamingConfig(db);
  await db.streamingConfig.update({
    where: { id: 'default' },
    data: {
      lastWatchlistSyncAt: now,
      lastWatchlistSyncSource: 'CSV_IMPORT',
      lastWatchlistSyncStatus: 'OK',
      lastWatchlistSyncError: null,
    },
  });

  const matchedRows = importedRows.filter((row) => row.platforms.length > 0);
  const hboMaxMatches = matchedRows.filter((row) => row.platforms.includes('HBO_MAX')).length;
  const globoplayMatches = matchedRows.filter((row) => row.platforms.includes('GLOBOPLAY')).length;

  // Stamp in-app availability timestamp for newly available unviewed watchlist titles.
  const newlyDetectedRows = matchedRows.filter(
    (row) => !row.isViewed && row.watchlistAvailableAt === null,
  );
  if (newlyDetectedRows.length > 0) {
    await db.streamingTitle.updateMany({
      where: { id: { in: newlyDetectedRows.map((row) => row.id) } },
      data: {
        watchlistAvailableAt: now,
        watchlistAvailableSeenAt: null,
      },
    });
  }

  // Notify Telegram for unnotified newly available unviewed watchlist titles when configured.
  const unnotifiedRows = matchedRows.filter(
    (row) => !row.isViewed && row.watchlistAvailableNotifiedAt === null,
  );
  let telegramNotified = false;
  if (
    options.notifyTelegram !== false &&
    unnotifiedRows.length > 0 &&
    isTelegramConfigured(options.notificationOptions)
  ) {
    const notifiable: NotifiableWatchlistTitle[] = unnotifiedRows.map((row) => ({
      id: row.id,
      title: row.title,
      mediaType: row.mediaType,
      imdbRating: toNumberOrNull(row.imdbRating),
      platforms: row.platforms,
      hboMaxUrl: row.hboMaxUrl,
      globoplayUrl: row.globoplayUrl,
      imdbUrl: row.imdbUrl,
    }));

    const delivery = await deliverStreamingNotifications(
      {
        runStatus: 'SUCCESS',
        newlyAvailableWatchlist: notifiable,
        limitations: [],
        errorMessage: null,
        checkedAt: now,
      },
      {
        ...options.notificationOptions,
        allowEmailFallback: false,
      },
    );
    telegramNotified = delivery.notified;
    if (delivery.notified) {
      await db.streamingTitle.updateMany({
        where: { id: { in: notifiable.map((item) => item.id) } },
        data: { watchlistAvailableNotifiedAt: now },
      });
    }
  }

  return {
    importedCount: parsedItems.length,
    removedFromWatchlistCount: idsToUnflag.length,
    matchedOnStreamingCount: matchedRows.length,
    hboMaxMatches,
    globoplayMatches,
    availabilityCheckedCount,
    availabilityLookupError,
    newlyAvailableCount: newlyDetectedRows.length,
    telegramNotified,
  };
}
