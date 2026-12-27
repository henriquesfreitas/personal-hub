import type {
  CorporateEventAiStatus,
  CorporateEventRunStatus,
  CorporateEventRunTrigger,
  Prisma,
  PrismaClient,
} from '../../generated/prisma/client.js';
import type {
  CorporateEventSourceFetchResult,
  MonitoredInvestmentTarget,
} from '../../types/corporate-event.js';
import { ConflictError } from '../../lib/errors.js';
import { getTodaySaoPauloIso, isoDateToUtcNoonOrNull } from '../../lib/date.js';
import { recoverStaleRuns, reserveSingleActiveRun } from '../../lib/sync-run.js';
import { createWeightedAverageCalculator } from '../weighted-average-calculator.js';
import { parseCorporateEventSuggestedAction } from '../../validators/corporate-event-validator.js';
import {
  buildTargetContextMap,
  isMonitoredInvestmentEligible,
  prefilterAndDeduplicateCandidates,
} from './event-prefilter.js';
import { fetchYahooSplitCandidates } from './sources/yahoo-splits-source.js';
import { fetchB3SupplementCandidates } from './sources/b3-supplement-source.js';
import { fetchCvmIpeCandidates } from './sources/cvm-ipe-source.js';
import { fetchB3FnetCandidates } from './sources/b3-fnet-source.js';
import {
  analyzeCorporateEventsWithGemini,
  DEFAULT_GEMINI_PRIMARY_MODEL,
  type AnalyzeCorporateEventsOptions,
  type CorporateEventAnalysisResult,
} from './gemini-corporate-event-analyzer.js';
import {
  deliverCorporateEventNotifications,
  type DeliverCorporateEventNotificationsOptions,
  type NotifiableCorporateEvent,
} from './corporate-event-notification-service.js';

const STALE_RUNNING_RUN_MS = 15 * 60 * 1_000;
const calculator = createWeightedAverageCalculator();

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
  analyzeEventsImpl?: typeof analyzeCorporateEventsWithGemini;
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

/** Loads active STOCK investments eligible for corporate events monitoring. */
export async function loadMonitoredInvestmentTargets(
  db: PrismaClient,
): Promise<MonitoredInvestmentTarget[]> {
  const rows = await db.investment.findMany({
    where: { archivedAt: null, type: 'STOCK' },
    include: {
      orders: {
        orderBy: [{ orderDate: 'asc' }, { createdAt: 'asc' }],
      },
    },
    orderBy: { ticker: 'asc' },
  });

  const targets: MonitoredInvestmentTarget[] = [];
  for (const row of rows) {
    const orderEntries = row.orders.map((o) => ({
      type: o.type,
      quantity: o.quantity.toNumber(),
      price: o.price.toNumber(),
    }));
    const position = calculator.computePosition(orderEntries);
    const targetBuyQuantity = row.targetBuyQuantity ? row.targetBuyQuantity.toNumber() : null;

    if (
      !isMonitoredInvestmentEligible({
        type: row.type,
        archivedAt: row.archivedAt,
        positionQuantity: position.quantity,
        targetBuyQuantity,
        monitorCorporateEvents: row.monitorCorporateEvents,
      })
    ) {
      continue;
    }

    targets.push({
      id: row.id,
      ticker: row.ticker,
      sector: row.sector,
      cvmCode: row.cvmCode,
      cnpj: row.cnpj,
      monitorCorporateEvents: row.monitorCorporateEvents,
      positionQuantity: position.quantity,
      positionAveragePrice: position.averagePrice,
      targetBuyPrice: row.targetBuyPrice ? row.targetBuyPrice.toNumber() : null,
      targetSellPrice: row.targetSellPrice ? row.targetSellPrice.toNumber() : null,
      targetBuyQuantity,
      targetSellQuantity: row.targetSellQuantity ? row.targetSellQuantity.toNumber() : null,
      existingOrders: row.orders.map((o) => ({
        id: o.id,
        type: o.type,
        quantity: o.quantity.toNumber(),
        price: o.price.toNumber(),
        orderDate: o.orderDate.toISOString().slice(0, 10),
      })),
    });
  }

  return targets;
}

async function fetchAllSources(
  db: PrismaClient,
  targets: MonitoredInvestmentTarget[],
  options: { lookbackDays: number; todayIso: string; fetchImpl?: typeof fetch },
): Promise<CorporateEventSourceFetchResult[]> {
  // Run Yahoo splits and B3 Supplement first so newly discovered cvmCode, cnpj,
  // and B3 tradingName metadata can be propagated before CVM IPE and B3 FNET run.
  const [yahooResult, b3Result] = await Promise.all([
    fetchYahooSplitCandidates(targets, { lookbackDays: Math.max(options.lookbackDays, 30) }),
    fetchB3SupplementCandidates(targets, {
      lookbackDays: Math.max(options.lookbackDays, 30),
      todayIso: options.todayIso,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    }),
  ]);

  const targetById = new Map(targets.map((t) => [t.id, t]));
  const applyMetadataUpdates = async (
    updates: readonly {
      investmentId: string;
      cvmCode?: string | null;
      cnpj?: string | null;
      tradingName?: string | null;
    }[],
  ): Promise<void> => {
    const metadataByInvestment = new Map<
      string,
      { cvmCode?: string; cnpj?: string; tradingName?: string }
    >();
    for (const update of updates) {
      const current = metadataByInvestment.get(update.investmentId) ?? {};
      if (update.cvmCode) current.cvmCode = update.cvmCode;
      if (update.cnpj) current.cnpj = update.cnpj;
      if (update.tradingName) current.tradingName = update.tradingName;
      metadataByInvestment.set(update.investmentId, current);
    }

    for (const [investmentId, meta] of metadataByInvestment.entries()) {
      const target = targetById.get(investmentId);
      if (target) {
        if (meta.cvmCode) target.cvmCode = meta.cvmCode;
        if (meta.cnpj) target.cnpj = meta.cnpj;
        if (meta.tradingName) target.tradingName = meta.tradingName;
      }
      if (meta.cvmCode || meta.cnpj) {
        await db.investment
          .update({
            where: { id: investmentId },
            data: {
              ...(meta.cvmCode ? { cvmCode: meta.cvmCode } : {}),
              ...(meta.cnpj ? { cnpj: meta.cnpj } : {}),
            },
          })
          .catch(() => {
            // Metadata cache update is best-effort; never abort the check run.
          });
      }
    }
  };

  await applyMetadataUpdates(b3Result.metadataUpdates);

  const [cvmResult, fnetResult] = await Promise.all([
    fetchCvmIpeCandidates(targets, {
      lookbackDays: options.lookbackDays,
      todayIso: options.todayIso,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    }),
    fetchB3FnetCandidates(targets, {
      lookbackDays: options.lookbackDays,
      todayIso: options.todayIso,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    }),
  ]);

  await applyMetadataUpdates(fnetResult.metadataUpdates);

  return [yahooResult, b3Result, cvmResult, fnetResult];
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
          : await fetchAllSources(db, targets, {
              lookbackDays,
              todayIso,
              ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
            });

    // Persist per-source logs.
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

    // Skip re-analyzing events that are already APPROVED or DISMISSED.
    const existingRows =
      deduplicated.length > 0
        ? await db.corporateEvent.findMany({
            where: { fingerprint: { in: deduplicated.map((c) => c.fingerprint) } },
            select: { id: true, fingerprint: true, status: true, notifiedAt: true },
          })
        : [];
    const existingByFingerprint = new Map(existingRows.map((r) => [r.fingerprint, r]));

    const candidatesToAnalyze = deduplicated.filter((candidate) => {
      const existing = existingByFingerprint.get(candidate.fingerprint);
      return !existing || existing.status === 'PENDING';
    });

    const targetsById = buildTargetContextMap(targets);
    const analyzeFn = options.analyzeEventsImpl ?? analyzeCorporateEventsWithGemini;

    let analysis: CorporateEventAnalysisResult;
    if (candidatesToAnalyze.length > 0) {
      analysis = await analyzeFn(candidatesToAnalyze, targetsById, {
        todayIso,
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

    let newAlertsCount = 0;
    for (const analyzed of analysis.events) {
      const existing = existingByFingerprint.get(analyzed.fingerprint);
      if (!analyzed.isImportant) {
        if (
          existing &&
          existing.status === 'PENDING' &&
          existing.notifiedAt === null &&
          analyzed.aiConfidence !== 'KEYWORD_ONLY'
        ) {
          await db.corporateEvent.update({
            where: { id: existing.id },
            data: { status: 'DISMISSED', resolvedAt: new Date() },
          });
        }
        continue;
      }

      if (existing && existing.status !== 'PENDING') {
        // Never overwrite APPROVED or DISMISSED decisions.
        continue;
      }

      const eventDateValue = isoDateToUtcNoonOrNull(analyzed.eventDate);
      const announcedAtValue = analyzed.announcedAt ? new Date(analyzed.announcedAt) : null;
      const suggestedJson = analyzed.suggestedAction as unknown as Prisma.InputJsonValue;

      if (!existing) {
        await db.corporateEvent.create({
          data: {
            investmentId: analyzed.investmentId,
            fingerprint: analyzed.fingerprint,
            type: analyzed.type,
            status: 'PENDING',
            title: analyzed.title,
            summary: analyzed.summary,
            eventDate: eventDateValue,
            announcedAt: announcedAtValue,
            sourceName: analyzed.sourceName,
            sourceUrl: analyzed.sourceUrl,
            aiConfidence: analyzed.aiConfidence,
            suggestedAction: suggestedJson,
          },
        });
        newAlertsCount += 1;
      } else {
        // Refresh pending event details without clobbering notifiedAt or status.
        await db.corporateEvent.update({
          where: { id: existing.id },
          data: {
            type: analyzed.type,
            title: analyzed.title,
            summary: analyzed.summary,
            eventDate: eventDateValue,
            announcedAt: announcedAtValue,
            sourceName: analyzed.sourceName,
            sourceUrl: analyzed.sourceUrl,
            aiConfidence: analyzed.aiConfidence,
            suggestedAction: suggestedJson,
          },
        });
      }
    }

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

      const notifiableEvents: NotifiableCorporateEvent[] = unnotifiedPending.map((row) => ({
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
