import type {
  CorporateEventAiStatus,
  CorporateEventRunStatus,
  CorporateEventRunTrigger,
  PrismaClient,
} from '../../generated/prisma/client.js';
import type {
  CorporateEventSourceFetchResult,
  MonitoredInvestmentTarget,
} from '../../types/corporate-event.js';
import { ConflictError } from '../../lib/errors.js';
import { getTodaySaoPauloIso } from '../../lib/date.js';
import { recoverStaleRuns, reserveSingleActiveRun } from '../../lib/sync-run.js';
import {
  parseCorporateEventSuggestedAction,
  parseCorporateEventUpdates,
} from '../../validators/corporate-event-validator.js';
import {
  buildTargetContextMap,
  prefilterAndDeduplicateCandidates,
} from './event-prefilter.js';
import { consolidateAnalyzedEvents } from './corporate-event-grouping.js';
import {
  analyzeCorporateEventsWithGemini,
  consolidatePendingEventsWithGemini,
  DEFAULT_GEMINI_PRIMARY_MODEL,
  type AnalyzeCorporateEventsOptions,
  type CorporateEventAnalysisResult,
} from './gemini-corporate-event-analyzer.js';
import {
  enrichCandidatesWithDocumentExcerpts,
  type EnrichCandidatesDocumentOptions,
} from './filing-document-fetcher.js';
import {
  deliverCorporateEventNotifications,
  filterTelegramNotifiableEvents,
  type DeliverCorporateEventNotificationsOptions,
  type NotifiableCorporateEvent,
} from './corporate-event-notification-service.js';
import {
  fetchAllCorporateEventSources,
  loadMonitoredInvestmentTargets,
} from './corporate-event-sources-runner.js';
import {
  buildPendingKeywordOnlyRetryCandidates,
  consolidateLegacyPendingEvents,
  loadExistingCorporateEventIndex,
  persistConsolidatedCorporateEvents,
  selectCandidatesToAnalyze,
} from './corporate-event-persistence.js';

export { loadMonitoredInvestmentTargets };

const STALE_RUNNING_RUN_MS = 15 * 60 * 1_000;

export class CorporateEventCheckAlreadyRunningError extends ConflictError {
  readonly activeRunId: string;

  constructor(activeRunId: string) {
    super('A corporate events check run is already in progress', { activeRunId });
    this.name = 'CorporateEventCheckAlreadyRunningError';
    this.activeRunId = activeRunId;
  }
}

export interface RunCorporateEventCheckOptions {
  trigger: CorporateEventRunTrigger;
  existingRunId?: string;
  notifyTelegram?: boolean;
  allowEmailFallback?: boolean;
  lookbackDays?: number;
  now?: Date;
  fetchImpl?: typeof fetch;
  fetchSourcesImpl?: (
    targets: readonly MonitoredInvestmentTarget[],
  ) => Promise<CorporateEventSourceFetchResult[]>;
  enrichDocumentsImpl?: (
    candidates: readonly ReturnType<typeof prefilterAndDeduplicateCandidates>[number][],
    options?: EnrichCandidatesDocumentOptions,
  ) => Promise<ReturnType<typeof prefilterAndDeduplicateCandidates>[number][]>;
  analyzeEventsImpl?: typeof analyzeCorporateEventsWithGemini;
  consolidatePendingEventsImpl?: typeof consolidatePendingEventsWithGemini;
  analyzeOptions?: AnalyzeCorporateEventsOptions;
  notificationOptions?: DeliverCorporateEventNotificationsOptions;
}

export interface CorporateEventCheckRunSummary {
  runId: string;
  status: CorporateEventRunStatus;
  tickersCheckedCount: number;
  sourcesCheckedCount: number;
  sourcesSucceededCount: number;
  rawEventsFetchedCount: number;
  newAlertsCount: number;
  aiStatus: CorporateEventAiStatus;
  aiModel: string | null;
  limitations: string[];
  errorMessage: string | null;
  telegramNotified: boolean;
  telegramError: string | null;
}

/** Marks any RUNNING check older than 15 minutes as FAILED (e.g. after a crash/restart). */
export async function recoverStaleCorporateEventRuns(
  db: PrismaClient,
  now: Date = new Date(),
): Promise<void> {
  await recoverStaleRuns(db.corporateEventCheckRun, STALE_RUNNING_RUN_MS, now);
}

/** Reserves a RUNNING CorporateEventCheckRun row, throwing if another run is active. */
export async function reserveCorporateEventCheckRun(
  db: PrismaClient,
  trigger: CorporateEventRunTrigger,
  now: Date = new Date(),
): Promise<{ id: string; startedAt: Date }> {
  return reserveSingleActiveRun(
    db.corporateEventCheckRun as unknown as Parameters<typeof reserveSingleActiveRun>[0],
    {
      staleMs: STALE_RUNNING_RUN_MS,
      now,
      data: {
        trigger,
        status: 'RUNNING',
        startedAt: now,
        aiProvider: 'gemini',
        aiModel: process.env['GEMINI_MODEL'] ?? DEFAULT_GEMINI_PRIMARY_MODEL,
        aiStatus: 'SKIPPED',
      },
      createAlreadyRunningError: (activeRunId) =>
        new CorporateEventCheckAlreadyRunningError(activeRunId),
    },
  );
}

/**
 * Executes a complete corporate-event sync cycle:
 * eligible tickers -> 4 sources -> metadata cache -> pre-filter & deduplicate ->
 * Gemini + deterministic analysis -> idempotent DB upsert -> Telegram/Resend notification.
 */
export async function runCorporateEventCheck(
  db: PrismaClient,
  options: RunCorporateEventCheckOptions,
): Promise<CorporateEventCheckRunSummary> {
  const now = options.now ?? new Date();
  const todayIso = getTodaySaoPauloIso(now);
  const lookbackDays = options.lookbackDays ?? 14;

  let runId = options.existingRunId;
  if (!runId) {
    const reserved = await reserveCorporateEventCheckRun(db, options.trigger, now);
    runId = reserved.id;
  }

  const limitations: string[] = [];

  try {
    const targets = await loadMonitoredInvestmentTargets(db);
    const tickersCheckedCount = targets.length;

    const sourceResults =
      tickersCheckedCount === 0
        ? []
        : options.fetchSourcesImpl
          ? await options.fetchSourcesImpl(targets)
          : await fetchAllCorporateEventSources(db, targets, {
              lookbackDays,
              todayIso,
              ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
            });

    if (sourceResults.length > 0) {
      await db.corporateEventCheckSourceLog.createMany({
        data: sourceResults.map((source) => ({
          runId,
          sourceKey: source.sourceKey,
          sourceName: source.sourceName,
          status: source.status,
          httpStatus: source.httpStatus,
          itemsFetched: source.itemsFetched,
          eventsMatched: source.eventsMatched,
          durationMs: source.durationMs,
          warningMessage: source.warningMessage?.slice(0, 500) ?? null,
          errorMessage: source.errorMessage?.slice(0, 500) ?? null,
        })),
      });
    }

    for (const source of sourceResults) {
      if (source.status === 'ERROR' && source.errorMessage) {
        limitations.push(`${source.sourceName}: ${source.errorMessage}`);
      } else if (source.status === 'WARNING' && source.warningMessage) {
        limitations.push(`${source.sourceName}: ${source.warningMessage}`);
      }
    }

    const sourcesCheckedCount = sourceResults.length;
    const sourcesSucceededCount = sourceResults.filter((s) => s.status === 'OK').length;
    const rawCandidates = sourceResults.flatMap((s) => s.candidates);
    const rawEventsFetchedCount = rawCandidates.length;

    const deduplicated = prefilterAndDeduplicateCandidates(rawCandidates);
    const targetsById = buildTargetContextMap(targets);
    const existingIndex = await loadExistingCorporateEventIndex(
      db,
      targets.map((t) => t.id),
      deduplicated.map((c) => c.fingerprint),
      targetsById,
    );

    const freshlySelected = selectCandidatesToAnalyze(
      deduplicated,
      existingIndex.existingByFingerprint,
    );
    const staleKeywordRetries = buildPendingKeywordOnlyRetryCandidates(
      existingIndex.pendingByInvestment,
      new Set(freshlySelected.map((c) => c.fingerprint)),
    );
    const candidatesToAnalyze = [...freshlySelected, ...staleKeywordRetries];
    const analyzeFn = options.analyzeEventsImpl ?? analyzeCorporateEventsWithGemini;

    let analysis: CorporateEventAnalysisResult;
    if (candidatesToAnalyze.length > 0) {
      const shouldEnrichDocuments =
        options.enrichDocumentsImpl !== undefined ||
        options.fetchSourcesImpl === undefined ||
        options.fetchImpl !== undefined;
      const enrichFn = options.enrichDocumentsImpl ?? enrichCandidatesWithDocumentExcerpts;
      const enrichedCandidates = shouldEnrichDocuments
        ? await enrichFn(candidatesToAnalyze, {
            ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
          })
        : candidatesToAnalyze;

      analysis = await analyzeFn(enrichedCandidates, targetsById, {
        todayIso,
        existingPendingEventsByInvestment: existingIndex.pendingByInvestment,
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        ...options.analyzeOptions,
      });
    } else {
      analysis = {
        provider: 'gemini',
        modelUsed: process.env['GEMINI_MODEL'] ?? DEFAULT_GEMINI_PRIMARY_MODEL,
        aiStatus: 'OK',
        aiErrorMessage: null,
        limitations: [],
        events: [],
      };
    }

    limitations.push(...analysis.limitations);

    const consolidated = consolidateAnalyzedEvents(analysis.events, {
      nowIso: now.toISOString(),
      existingPendingByInvestment: existingIndex.pendingByInvestment,
    });

    const { newAlertsCount } = await persistConsolidatedCorporateEvents(
      db,
      consolidated,
      existingIndex,
      now,
    );

    const legacyResult = await consolidateLegacyPendingEvents(
      db,
      existingIndex.pendingByInvestment,
      {
        todayIso,
        now,
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        ...(options.consolidatePendingEventsImpl
          ? { consolidatePendingEventsImpl: options.consolidatePendingEventsImpl }
          : {}),
        ...(options.analyzeOptions ? { analyzeOptions: options.analyzeOptions } : {}),
      },
    );
    limitations.push(...legacyResult.limitations);

    const allSourcesErrored =
      sourcesCheckedCount > 0 && sourceResults.every((s) => s.status === 'ERROR');
    const hasWarningsOrErrors =
      limitations.length > 0 ||
      sourcesSucceededCount < sourcesCheckedCount ||
      analysis.aiStatus === 'PARTIAL' ||
      analysis.aiStatus === 'FAILED';

    const status: CorporateEventRunStatus = allSourcesErrored
      ? 'FAILED'
      : hasWarningsOrErrors
        ? 'PARTIAL'
        : 'SUCCESS';

    let telegramNotified = false;
    let telegramError: string | null = null;

    if (options.notifyTelegram) {
      const unnotifiedPending = await db.corporateEvent.findMany({
        where: { status: 'PENDING', notifiedAt: null },
        include: { investment: { select: { ticker: true } } },
        orderBy: [{ eventDate: 'asc' }, { createdAt: 'asc' }],
      });

      const allUnnotifiedEvents: NotifiableCorporateEvent[] = unnotifiedPending.map((row) => ({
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

      // Only alert via Telegram for portfolio-mutation suggestions or HIGH-severity events.
      // Informational LOW/MEDIUM events stay visible in the app and keep notifiedAt = null.
      const notifiableEvents = filterTelegramNotifiableEvents(allUnnotifiedEvents);

      const delivery = await deliverCorporateEventNotifications(
        {
          runStatus: status,
          pendingEvents: notifiableEvents,
          limitations,
          errorMessage: allSourcesErrored ? 'All corporate-event sources failed.' : null,
          checkedAt: now,
        },
        {
          allowEmailFallback: options.allowEmailFallback ?? false,
          ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
          ...options.notificationOptions,
        },
      );

      telegramNotified = delivery.notified;
      telegramError = delivery.error;

      // Mark notifiedAt ONLY after notification delivery succeeded.
      if (delivery.notified && notifiableEvents.length > 0) {
        await db.corporateEvent.updateMany({
          where: { id: { in: notifiableEvents.map((e) => e.id) } },
          data: { notifiedAt: new Date() },
        });
      }
    }

    const finishedAt = new Date();
    const errorMessage = allSourcesErrored ? 'All corporate-event sources failed.' : null;

    await db.corporateEventCheckRun.update({
      where: { id: runId },
      data: {
        status,
        finishedAt,
        tickersCheckedCount,
        sourcesCheckedCount,
        sourcesSucceededCount,
        rawEventsFetchedCount,
        newAlertsCount,
        aiProvider: analysis.provider,
        aiModel: analysis.modelUsed,
        aiStatus: analysis.aiStatus,
        aiErrorMessage: analysis.aiErrorMessage?.slice(0, 1000) ?? null,
        limitations,
        errorMessage,
        telegramNotified,
        telegramError,
      },
    });

    return {
      runId,
      status,
      tickersCheckedCount,
      sourcesCheckedCount,
      sourcesSucceededCount,
      rawEventsFetchedCount,
      newAlertsCount,
      aiStatus: analysis.aiStatus,
      aiModel: analysis.modelUsed,
      limitations,
      errorMessage,
      telegramNotified,
      telegramError,
    };
  } catch (error: unknown) {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 1000);
    await db.corporateEventCheckRun
      .update({
        where: { id: runId },
        data: {
          status: 'FAILED',
          finishedAt: new Date(),
          errorMessage: message,
          limitations,
        },
      })
      .catch(() => {
        // Preserve original error.
      });
    throw error;
  }
}
