import 'dotenv/config';
import type { PrismaClient } from '../generated/prisma/client.js';
import { isDirectExecution, runCronJob, type CronJobContext } from '../lib/cron-runner.js';
import { runConcursoSearch } from '../services/concursos/concurso-sync-service.js';
import { formatActiveConcursosStdout } from '../services/concursos/concurso-notification-service.js';

export async function runConcursosSearchTask(
  prisma: PrismaClient,
  { printOnly, log }: CronJobContext,
): Promise<void> {
  if (printOnly) {
    const [concursos, latestRun] = await Promise.all([
      prisma.concurso.findMany({
        where: {
          isDismissed: false,
          status: { in: ['OPEN', 'UPCOMING'] },
        },
        orderBy: [{ status: 'asc' }, { registrationEnd: 'asc' }, { firstSeenAt: 'desc' }],
      }),
      prisma.concursoSearchRun.findFirst({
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

    console.log(formatActiveConcursosStdout(concursos, latestRun));
    return;
  }

  const startedAt = new Date();
  log(`[concursos] Scheduled search started at ${startedAt.toISOString()}`);

  const summary = await runConcursoSearch(prisma, {
    trigger: 'SCHEDULED',
    notifyTelegram: true,
    allowEmailFallback: true,
  });

  log(
    `[concursos] Finished run ${summary.runId}: status=${summary.status}, ` +
      `sources=${String(summary.sourcesSucceededCount)}/${String(summary.sourcesCheckedCount)}, ` +
      `scraped=${String(summary.itemsScrapedCount)}, evaluated=${String(summary.candidatesEvaluatedCount)}, ` +
      `new=${String(summary.newFoundCount)}, opened=${String(summary.reopenedOrOpenedCount)}, ` +
      `closed=${String(summary.closedCount)}, ai=${summary.aiStatus} (${summary.aiModel ?? 'none'}), ` +
      `telegramNotified=${String(summary.telegramNotified)}`,
  );

  if (summary.limitations.length > 0) {
    log(`[concursos] Limitations: ${summary.limitations.join(' | ')}`);
  }

  if (summary.status === 'FAILED') {
    process.exitCode = 1;
  }
}

if (isDirectExecution(__filename)) {
  void runCronJob({
    jobName: 'concursos search',
    logPrefix: 'concursos',
    task: runConcursosSearchTask,
  });
}
