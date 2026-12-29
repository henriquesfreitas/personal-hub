import type {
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
  type FetchImdbWatchlistOptions,
} from './imdb-watchlist-service.js';
import {
  deliverStreamingNotifications,
  isTelegramConfigured,
  type DeliverStreamingNotificationsOptions,
  type NotifiableWatchlistTitle,
} from './streaming-notification-service.js';
import {
  applyAvailabilityLookupMatches,
  buildStreamingTitleIndex,
  upsertAndPruneCatalogTitles,
  upsertWatchlistItems,
} from './streaming-sync-persistence.js';
import {
  importImdbWatchlistCsvWithConfig,
  MAX_AVAILABILITY_LOOKUPS_PER_RUN,
  type ImportImdbWatchlistCsvOptions,
} from './streaming-watchlist-csv-importer.js';
import type {
  CatalogSliceFetchResult,
  StreamingSourceLogEntry,
  StreamingSyncRunSummary,
  StreamingSyncScope,
  WatchlistAvailabilityLookupResult,
  WatchlistCsvImportResult,
  WatchlistFetchResult,
} from './types.js';

export type { ImportImdbWatchlistCsvOptions };

export const STREAMING_STALE_RUNNING_RUN_MS = 20 * 60 * 1_000;
const STALE_RUNNING_RUN_MS = STREAMING_STALE_RUNNING_RUN_MS;

export class StreamingSyncAlreadyRunningError extends ConflictError {
  readonly activeRunId: string;

  constructor(activeRunId: string) {
    super('A streaming sync run is already in progress', { activeRunId });
    this.name = 'StreamingSyncAlreadyRunningError';
    this.activeRunId = activeRunId;
  }
}

/**
 * Ensures the singleton StreamingConfig row exists and returns it.
 * Reads via `findUnique` first so normal GET requests do not issue write upserts.
 */
export async function ensureStreamingConfig(db: PrismaClient): Promise<StreamingConfig> {
  const existing = await db.streamingConfig.findUnique({ where: { id: 'default' } });
  if (existing) {
    return existing;
  }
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
    const index = buildStreamingTitleIndex(existingRows);

    let newCatalogTitlesCount = 0;
    if (runCatalog) {
      const catalogStats = await upsertAndPruneCatalogTitles(db, index, sliceResults, {
        minImdbRating,
        now,
      });
      newCatalogTitlesCount = catalogStats.newCatalogTitlesCount;
    }

    if (runWatchlist && watchlistResult && watchlistResult.items.length > 0) {
      await upsertWatchlistItems(db, index, watchlistResult.items, {
        now,
        includePosterUrl: true,
        pruneMissing: watchlistResult.sourceLog.status === 'OK',
      });
    }

    // Bounded JustWatch availability check for unmatched watchlist titles (e.g. IMDb < 7.0 or missing poster/offers).
    const unmatchedWatchlist = Array.from(index.byId.values()).filter(
      (row): row is (typeof existingRows)[number] & { imdbId: string } =>
        row.inWatchlist && row.imdbId !== null && row.platforms.length === 0,
    );
    if (
      unmatchedWatchlist.length > 0 &&
      (runCatalog || (runWatchlist && watchlistResult?.items.length))
    ) {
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

      await applyAvailabilityLookupMatches(db, index, lookupResult.matches);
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

export async function importImdbWatchlistCsv(
  db: PrismaClient,
  csvText: string,
  options: ImportImdbWatchlistCsvOptions = {},
): Promise<WatchlistCsvImportResult> {
  return importImdbWatchlistCsvWithConfig(db, csvText, ensureStreamingConfig, options);
}
