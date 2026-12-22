import 'dotenv/config';
import { isDirectExecution, runCronJob } from '../lib/cron-runner.js';
import {
  ensureStreamingConfig,
  runStreamingSync,
} from '../services/streaming/streaming-sync-service.js';
import { formatStreamingStatusStdout } from '../services/streaming/streaming-notification-service.js';

if (isDirectExecution(__filename)) {
  void runCronJob({
    jobName: 'streaming catalog sync',
    logPrefix: 'streaming',
    async task(prisma, { printOnly, log }) {
      if (printOnly) {
        const config = await ensureStreamingConfig(prisma);
        const minRating = Number(config.minImdbRating);
        const [allRows, latestRun] = await Promise.all([
          prisma.streamingTitle.findMany({
            select: {
              id: true,
              title: true,
              mediaType: true,
              imdbRating: true,
              platforms: true,
              hboMaxUrl: true,
              globoplayUrl: true,
              imdbUrl: true,
              inWatchlist: true,
              isViewed: true,
            },
            orderBy: [{ imdbRating: 'desc' }, { title: 'asc' }],
          }),
          prisma.streamingSyncRun.findFirst({
            orderBy: { startedAt: 'desc' },
            select: {
              status: true,
              startedAt: true,
              sourcesCheckedCount: true,
              sourcesSucceededCount: true,
              limitations: true,
              errorMessage: true,
            },
          }),
        ]);

        const catalogRows = allRows.filter(
          (r) => r.platforms.length > 0 && r.imdbRating !== null && Number(r.imdbRating) >= minRating,
        );
        const watchlistRows = allRows.filter((r) => r.inWatchlist);
        const availableWatchlistTitles = watchlistRows
          .filter((r) => !r.isViewed && r.platforms.length > 0)
          .map((r) => ({
            id: r.id,
            title: r.title,
            mediaType: r.mediaType,
            imdbRating: r.imdbRating === null ? null : Number(r.imdbRating),
            platforms: r.platforms,
            hboMaxUrl: r.hboMaxUrl,
            globoplayUrl: r.globoplayUrl,
            imdbUrl: r.imdbUrl,
          }));

        console.log(
          formatStreamingStatusStdout({
            totalCatalogTitles: catalogRows.length,
            unviewedCatalogTitles: catalogRows.filter((r) => !r.isViewed).length,
            totalWatchlistTitles: watchlistRows.length,
            availableWatchlistTitles,
            watchlistAutoSyncEnabled: config.watchlistAutoSyncEnabled,
            lastWatchlistSyncStatus: config.lastWatchlistSyncStatus,
            latestRun,
          }),
        );
        return;
      }

      const startedAt = new Date();
      log(`[streaming] Scheduled sync started at ${startedAt.toISOString()}`);

      const summary = await runStreamingSync(prisma, {
        trigger: 'SCHEDULED',
        scope: 'ALL',
        notifyTelegram: true,
        allowEmailFallback: true,
      });

      log(
        `[streaming] Finished run ${summary.runId}: status=${summary.status}, ` +
          `sources=${String(summary.sourcesSucceededCount)}/${String(summary.sourcesCheckedCount)}, ` +
          `catalogFetched=${String(summary.catalogTitlesFetchedCount)}, ` +
          `watchlistFetched=${String(summary.watchlistTitlesFetchedCount)}, ` +
          `newCatalog=${String(summary.newCatalogTitlesCount)}, ` +
          `newWatchlistMatches=${String(summary.newWatchlistMatchesCount)}, ` +
          `telegramNotified=${String(summary.telegramNotified)}`,
      );

      if (summary.limitations.length > 0) {
        log(`[streaming] Limitations: ${summary.limitations.join(' | ')}`);
      }

      if (summary.status === 'FAILED') {
        process.exitCode = 1;
      }
    },
  });
}
