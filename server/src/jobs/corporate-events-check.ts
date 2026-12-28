import 'dotenv/config';
import { isDirectExecution, runCronJob } from '../lib/cron-runner.js';
import { runCorporateEventCheck } from '../services/corporate-events/corporate-event-sync-service.js';
import {
  formatPendingCorporateEventsStdout,
  type NotifiableCorporateEvent,
} from '../services/corporate-events/corporate-event-notification-service.js';
import {
  parseCorporateEventSuggestedAction,
  parseCorporateEventUpdates,
} from '../validators/corporate-event-validator.js';

if (isDirectExecution(__filename)) {
  void runCronJob({
    jobName: 'corporate events monitor',
    logPrefix: 'corporate-events',
    async task(prisma, { printOnly, log }) {
      if (printOnly) {
        const [pendingRows, latestRun] = await Promise.all([
          prisma.corporateEvent.findMany({
            where: { status: 'PENDING' },
            include: { investment: { select: { ticker: true } } },
            orderBy: [{ eventDate: 'asc' }, { createdAt: 'desc' }],
          }),
          prisma.corporateEventCheckRun.findFirst({
            orderBy: { startedAt: 'desc' },
            select: {
              status: true,
              startedAt: true,
              tickersCheckedCount: true,
              sourcesCheckedCount: true,
              sourcesSucceededCount: true,
              limitations: true,
              errorMessage: true,
            },
          }),
        ]);

        const pendingEvents: NotifiableCorporateEvent[] = pendingRows.map((row) => ({
          id: row.id,
          ticker: row.investment.ticker,
          type: row.type,
          title: row.title,
          summary: row.summary,
          eventDate: row.eventDate,
          sourceName: row.sourceName,
          sourceUrl: row.sourceUrl,
          updates: parseCorporateEventUpdates(row.updates),
          suggestedAction: parseCorporateEventSuggestedAction(row.suggestedAction),
        }));

        console.log(formatPendingCorporateEventsStdout(pendingEvents, latestRun));
        return;
      }

      const startedAt = new Date();
      log(`[corporate-events] Scheduled check started at ${startedAt.toISOString()}`);

      const summary = await runCorporateEventCheck(prisma, {
        trigger: 'SCHEDULED',
        notifyTelegram: true,
        allowEmailFallback: true,
      });

      log(
        `[corporate-events] Finished run ${summary.runId}: status=${summary.status}, ` +
          `tickers=${String(summary.tickersCheckedCount)}, ` +
          `sources=${String(summary.sourcesSucceededCount)}/${String(summary.sourcesCheckedCount)}, ` +
          `raw=${String(summary.rawEventsFetchedCount)}, newAlerts=${String(summary.newAlertsCount)}, ` +
          `ai=${summary.aiStatus} (${summary.aiModel ?? 'none'}), ` +
          `telegramNotified=${String(summary.telegramNotified)}`,
      );

      if (summary.limitations.length > 0) {
        log(`[corporate-events] Limitations: ${summary.limitations.join(' | ')}`);
      }

      if (summary.status === 'FAILED') {
        process.exitCode = 1;
      }
    },
  });
}
