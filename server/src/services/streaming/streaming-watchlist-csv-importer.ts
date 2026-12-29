import type { PrismaClient, StreamingConfig } from '../../generated/prisma/client.js';
import { toNumberOrNull } from '../../lib/text.js';
import {
  lookupWatchlistAvailability,
  resolveBrazilFlatratePackages,
  type JustWatchPackageMap,
  type LookupWatchlistAvailabilityOptions,
  type WatchlistAvailabilityCandidate,
} from './justwatch-client.js';
import { parseImdbWatchlistCsv } from './imdb-watchlist-service.js';
import {
  deliverStreamingNotifications,
  isTelegramConfigured,
  type DeliverStreamingNotificationsOptions,
  type NotifiableWatchlistTitle,
} from './streaming-notification-service.js';
import {
  applyAvailabilityLookupMatches,
  buildStreamingTitleIndex,
  upsertWatchlistItems,
} from './streaming-sync-persistence.js';
import type {
  WatchlistAvailabilityLookupResult,
  WatchlistCsvImportResult,
} from './types.js';

export const MAX_AVAILABILITY_LOOKUPS_PER_RUN = 25;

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
export async function importImdbWatchlistCsvWithConfig(
  db: PrismaClient,
  csvText: string,
  ensureConfig: (db: PrismaClient) => Promise<StreamingConfig>,
  options: ImportImdbWatchlistCsvOptions = {},
): Promise<WatchlistCsvImportResult> {
  const now = options.now ?? new Date();
  const parsedItems = parseImdbWatchlistCsv(csvText);

  const existingRows = await db.streamingTitle.findMany();
  const index = buildStreamingTitleIndex(existingRows);

  const { upsertedRows: importedRows, removedCount: removedFromWatchlistCount } =
    await upsertWatchlistItems(db, index, parsedItems, {
      now,
      includePosterUrl: false,
      pruneMissing: true,
    });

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

      const updatedByImdbId = await applyAvailabilityLookupMatches(
        db,
        index,
        lookupResult.matches,
      );
      for (let i = 0; i < importedRows.length; i += 1) {
        const current = importedRows[i];
        const updated = current?.imdbId ? updatedByImdbId.get(current.imdbId) : undefined;
        if (updated) {
          importedRows[i] = updated;
        }
      }
    }
  }

  await ensureConfig(db);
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
    removedFromWatchlistCount,
    matchedOnStreamingCount: matchedRows.length,
    hboMaxMatches,
    globoplayMatches,
    availabilityCheckedCount,
    availabilityLookupError,
    newlyAvailableCount: newlyDetectedRows.length,
    telegramNotified,
  };
}
