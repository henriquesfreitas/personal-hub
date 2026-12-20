import 'dotenv/config';
import { resolve } from 'node:path';
import { createPrismaClient } from '../lib/create-prisma-client.js';
import { runCorporateEventCheck } from '../services/corporate-events/corporate-event-sync-service.js';
import {
  formatPendingCorporateEventsStdout,
  type NotifiableCorporateEvent,
} from '../services/corporate-events/corporate-event-notification-service.js';
import { parseCorporateEventSuggestedAction } from '../validators/corporate-event-validator.js';
import { sendJobErrorEmail } from './job-error-email.js';

const prisma = createPrismaClient();
const printOnly = process.argv.includes('--stdout');

function log(message: string): void {
  if (printOnly) {
    console.error(message);
  } else {
    console.log(message);
  }
}

async function run(): Promise<void> {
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
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(__filename)) {
  run()
    .catch(async (error: unknown) => {
      const message = error instanceof Error ? error.stack ?? error.message : String(error);
      console.error(`[corporate-events] Job failed unexpectedly: ${message}`);
      if (!printOnly) {
        try {
          await sendJobErrorEmail('corporate events monitor', error);
          console.log('[corporate-events] Failure email accepted by Resend.');
        } catch (emailError: unknown) {
          const emailMessage =
            emailError instanceof Error ? emailError.message : String(emailError);
          console.error(`[corporate-events] Could not send failure email: ${emailMessage}`);
        }
      }
      process.exitCode = 1;
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}
