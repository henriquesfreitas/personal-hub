import type {
  CorporateEventAiStatus,
  CorporateEventRunStatus,
  CorporateEventRunTrigger,
  Prisma,
  PrismaClient,
} from '../../generated/prisma/client.js';
import type {
  CorporateEventSourceFetchResult,
  CorporateEventType,
  CorporateEventUpdateEntry,
  ExistingPendingCorporateEventContext,
  MonitoredInvestmentTarget,
} from '../../types/corporate-event.js';
import { ConflictError } from '../../lib/errors.js';
import { getTodaySaoPauloIso, isoDateToUtcNoonOrNull } from '../../lib/date.js';
import { recoverStaleRuns, reserveSingleActiveRun } from '../../lib/sync-run.js';
import { createWeightedAverageCalculator } from '../weighted-average-calculator.js';
import {
  parseCorporateEventSuggestedAction,
  parseCorporateEventUpdates,
} from '../../validators/corporate-event-validator.js';
import {
  buildTargetContextMap,
  isMonitoredInvestmentEligible,
  prefilterAndDeduplicateCandidates,
} from './event-prefilter.js';
import {
  areDatesWithinThemeWindow,
  buildGroupedSuggestedComment,
  consolidateAnalyzedEvents,
  mergeEventUpdates,
  mergeFingerprints,
  mergeSourceNames,
  mergeSuggestedActions,
  pickLatestIsoDate,
  pickLatestIsoTimestamp,
  seedInitialUpdateEntry,
} from './corporate-event-grouping.js';
import { fetchYahooSplitCandidates } from './sources/yahoo-splits-source.js';
import { fetchB3SupplementCandidates } from './sources/b3-supplement-source.js';
import { fetchCvmIpeCandidates } from './sources/cvm-ipe-source.js';
import { fetchB3FnetCandidates } from './sources/b3-fnet-source.js';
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
    const targetsById = buildTargetContextMap(targets);
    const targetIds = targets.map((t) => t.id);
    const candidateFingerprints = deduplicated.map((c) => c.fingerprint);

    interface ExistingCorporateEventRow {
      id: string;
      investmentId?: string;
      fingerprint: string;
      themeKey?: string | null;
      sourceFingerprints?: string[];
      type?: CorporateEventType;
      status: 'PENDING' | 'APPROVED' | 'DISMISSED';
      title?: string;
      summary?: string;
      eventDate?: Date | null;
      announcedAt?: Date | null;
      sourceName?: string;
      sourceUrl?: string | null;
      aiConfidence?: string | null;
      updates?: unknown;
      suggestedAction?: unknown;
      notifiedAt: Date | null;
      createdAt?: Date;
    }

    // Fetch existing events matching incoming fingerprints (any status) AND active PENDING
    // events for monitored investments (used for same-theme merging and legacy consolidation).
    const existingRows: ExistingCorporateEventRow[] =
      targetIds.length > 0
        ? await db.corporateEvent.findMany({
            where: {
              OR: [
                ...(candidateFingerprints.length > 0
                  ? [
                      { fingerprint: { in: candidateFingerprints } },
                      { sourceFingerprints: { hasSome: candidateFingerprints } },
                    ]
                  : []),
                { investmentId: { in: targetIds }, status: 'PENDING' },
              ],
            },
            select: {
              id: true,
              investmentId: true,
              fingerprint: true,
              themeKey: true,
              sourceFingerprints: true,
              type: true,
              status: true,
              title: true,
              summary: true,
              eventDate: true,
              announcedAt: true,
              sourceName: true,
              sourceUrl: true,
              aiConfidence: true,
              updates: true,
              suggestedAction: true,
              notifiedAt: true,
              createdAt: true,
            },
          })
        : [];

    const existingById = new Map<string, ExistingCorporateEventRow>();
    const existingByFingerprint = new Map<string, ExistingCorporateEventRow>();
    const pendingByInvestment = new Map<string, ExistingPendingCorporateEventContext[]>();

    const toPendingContext = (
      row: ExistingCorporateEventRow,
      ticker: string,
    ): ExistingPendingCorporateEventContext => ({
      id: row.id,
      investmentId: row.investmentId ?? '',
      ticker,
      fingerprint: row.fingerprint,
      themeKey: row.themeKey ?? null,
      sourceFingerprints: mergeFingerprints(row.fingerprint, row.sourceFingerprints),
      type: row.type ?? 'OTHER',
      title: row.title ?? '',
      summary: row.summary ?? '',
      eventDate: row.eventDate ? row.eventDate.toISOString().slice(0, 10) : null,
      announcedAt: row.announcedAt ? row.announcedAt.toISOString() : null,
      sourceName: row.sourceName ?? '',
      sourceUrl: row.sourceUrl ?? null,
      aiConfidence: row.aiConfidence ?? null,
      updates: parseCorporateEventUpdates(row.updates),
      suggestedAction: parseCorporateEventSuggestedAction(row.suggestedAction),
      notifiedAt: row.notifiedAt ? row.notifiedAt.toISOString() : null,
    });

    const registerExistingRow = (row: ExistingCorporateEventRow): void => {
      existingById.set(row.id, row);
      for (const fp of mergeFingerprints(row.fingerprint, row.sourceFingerprints)) {
        existingByFingerprint.set(fp, row);
      }
      if (row.status === 'PENDING' && row.investmentId) {
        const target = targetsById.get(row.investmentId);
        if (target) {
          const ctx = toPendingContext(row, target.ticker);
          const list = pendingByInvestment.get(row.investmentId) ?? [];
          const idx = list.findIndex((item) => item.id === row.id);
          if (idx >= 0) {
            list[idx] = ctx;
          } else {
            list.push(ctx);
          }
          pendingByInvestment.set(row.investmentId, list);
        }
      }
    };

    for (const row of existingRows) {
      registerExistingRow(row);
    }

    const candidatesToAnalyze = deduplicated.filter((candidate) => {
      const existing = existingByFingerprint.get(candidate.fingerprint);
      if (!existing) return true;
      if (existing.status !== 'PENDING') return false;

      const absorbedCount = mergeFingerprints(
        existing.fingerprint,
        existing.sourceFingerprints,
      ).length;
      const parsedUpdates = parseCorporateEventUpdates(existing.updates);
      const isSecondaryFingerprint = existing.fingerprint !== candidate.fingerprint;
      const isAlreadyGrouped = absorbedCount > 1 || parsedUpdates.length > 1;
      if (isSecondaryFingerprint || isAlreadyGrouped) return false;
      if (existing.notifiedAt !== null && existing.aiConfidence !== 'KEYWORD_ONLY') {
        return false;
      }
      return true;
    });

    const analyzeFn = options.analyzeEventsImpl ?? analyzeCorporateEventsWithGemini;

    let analysis: CorporateEventAnalysisResult;
    if (candidatesToAnalyze.length > 0) {
      // Best-effort download & text extraction of official CVM/FNET filings so Gemini can
      // explain what actually changes and the concrete impacts instead of only restating CSV titles.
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
        existingPendingEventsByInvestment: pendingByInvestment,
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
      existingPendingByInvestment: pendingByInvestment,
    });

    for (const ignored of consolidated.ignoredEvents) {
      const existing = existingByFingerprint.get(ignored.fingerprint);
      if (
        existing &&
        existing.status === 'PENDING' &&
        existing.notifiedAt === null &&
        ignored.aiConfidence !== 'KEYWORD_ONLY'
      ) {
        await db.corporateEvent.update({
          where: { id: existing.id },
          data: { status: 'DISMISSED', resolvedAt: new Date() },
        });
        existing.status = 'DISMISSED';
        if (existing.investmentId) {
          const list = pendingByInvestment.get(existing.investmentId);
          if (list) {
            pendingByInvestment.set(
              existing.investmentId,
              list.filter((item) => item.id !== existing.id),
            );
          }
        }
      }
    }

    let newAlertsCount = 0;
    for (const grouped of consolidated.groupedEvents) {
      const mergeTarget = grouped.mergeTargetEventId
        ? existingById.get(grouped.mergeTargetEventId)
        : undefined;

      // Case 1: Merge follow-up filing(s) into an existing PENDING event on the same ticker & theme.
      if (mergeTarget && mergeTarget.status === 'PENDING' && mergeTarget.fingerprint !== grouped.fingerprint) {
        const mergedFingerprints = mergeFingerprints(
          mergeTarget.fingerprint,
          mergeTarget.sourceFingerprints,
          grouped.sourceFingerprints,
        );
        const nextThemeKey = grouped.themeKey ?? mergeTarget.themeKey ?? null;

        if (!grouped.hasNewUpdate) {
          // Pure companion/duplicate filing with no materially new development:
          // absorb fingerprints without resetting notifiedAt or duplicating updates.
          await db.corporateEvent.update({
            where: { id: mergeTarget.id },
            data: {
              sourceFingerprints: mergedFingerprints,
              ...(nextThemeKey && !mergeTarget.themeKey ? { themeKey: nextThemeKey } : {}),
              ...(!mergeTarget.sourceUrl && grouped.sourceUrl
                ? { sourceUrl: grouped.sourceUrl }
                : {}),
            },
          });
          mergeTarget.sourceFingerprints = mergedFingerprints;
          mergeTarget.themeKey = nextThemeKey;
          registerExistingRow(mergeTarget);
          continue;
        }

        const existingUpdates = parseCorporateEventUpdates(mergeTarget.updates);
        const baseUpdates: CorporateEventUpdateEntry[] =
          existingUpdates.length > 0
            ? existingUpdates
            : [
                seedInitialUpdateEntry({
                  fingerprint: mergeTarget.fingerprint,
                  eventDate: mergeTarget.eventDate
                    ? mergeTarget.eventDate.toISOString().slice(0, 10)
                    : null,
                  announcedAt: mergeTarget.announcedAt
                    ? mergeTarget.announcedAt.toISOString()
                    : null,
                  title: mergeTarget.title ?? grouped.title,
                  summary: mergeTarget.summary ?? '',
                  sourceName: mergeTarget.sourceName ?? grouped.sourceName,
                  sourceUrl: mergeTarget.sourceUrl ?? null,
                  recordedAt: mergeTarget.createdAt?.toISOString() ?? now.toISOString(),
                }),
              ];

        const mergedUpdates = mergeEventUpdates(baseUpdates, grouped.updates);
        const mergedSources = mergeSourceNames(
          mergeTarget.sourceName ?? '',
          grouped.sourceName,
        );
        const latestEventDateIso = pickLatestIsoDate(
          mergeTarget.eventDate ? mergeTarget.eventDate.toISOString().slice(0, 10) : null,
          grouped.eventDate,
        );
        const latestAnnouncedIso = pickLatestIsoTimestamp(
          mergeTarget.announcedAt ? mergeTarget.announcedAt.toISOString() : null,
          grouped.announcedAt,
        );
        const latestSourceUrl = grouped.sourceUrl ?? mergeTarget.sourceUrl ?? null;

        const updatedComment = buildGroupedSuggestedComment(
          grouped.title,
          grouped.summary,
          mergedUpdates,
          mergedSources,
          latestSourceUrl,
        );
        const mergedSuggestedAction = mergeSuggestedActions(
          parseCorporateEventSuggestedAction(mergeTarget.suggestedAction),
          grouped.suggestedAction,
          {
            incomingIsStructured: grouped.isStructured,
            updatedComment,
          },
        );

        const wasAlreadyNotified = mergeTarget.notifiedAt !== null;
        await db.corporateEvent.update({
          where: { id: mergeTarget.id },
          data: {
            themeKey: nextThemeKey,
            sourceFingerprints: mergedFingerprints,
            type: grouped.type,
            title: grouped.title,
            summary: grouped.summary,
            eventDate: isoDateToUtcNoonOrNull(latestEventDateIso),
            announcedAt: latestAnnouncedIso ? new Date(latestAnnouncedIso) : null,
            sourceName: mergedSources,
            sourceUrl: latestSourceUrl,
            aiConfidence: grouped.aiConfidence,
            updates: mergedUpdates as unknown as Prisma.InputJsonValue,
            suggestedAction: mergedSuggestedAction as unknown as Prisma.InputJsonValue,
            ...(wasAlreadyNotified ? { notifiedAt: null } : {}),
          },
        });

        if (wasAlreadyNotified) {
          newAlertsCount += 1;
          mergeTarget.notifiedAt = null;
        }
        mergeTarget.themeKey = nextThemeKey;
        mergeTarget.sourceFingerprints = mergedFingerprints;
        mergeTarget.type = grouped.type;
        mergeTarget.title = grouped.title;
        mergeTarget.summary = grouped.summary;
        mergeTarget.eventDate = isoDateToUtcNoonOrNull(latestEventDateIso);
        mergeTarget.announcedAt = latestAnnouncedIso ? new Date(latestAnnouncedIso) : null;
        mergeTarget.sourceName = mergedSources;
        mergeTarget.sourceUrl = latestSourceUrl;
        mergeTarget.aiConfidence = grouped.aiConfidence;
        mergeTarget.updates = mergedUpdates;
        mergeTarget.suggestedAction = mergedSuggestedAction;
        registerExistingRow(mergeTarget);
        continue;
      }

      const existing = existingByFingerprint.get(grouped.fingerprint);
      if (existing && existing.status !== 'PENDING') {
        // Never overwrite APPROVED or DISMISSED decisions.
        continue;
      }

      const eventDateValue = isoDateToUtcNoonOrNull(grouped.eventDate);
      const announcedAtValue = grouped.announcedAt ? new Date(grouped.announcedAt) : null;
      const suggestedJson = grouped.suggestedAction as unknown as Prisma.InputJsonValue;
      const updatesJson =
        grouped.updates.length > 0
          ? (grouped.updates as unknown as Prisma.InputJsonValue)
          : undefined;

      if (!existing) {
        const created = await db.corporateEvent.create({
          data: {
            investmentId: grouped.investmentId,
            fingerprint: grouped.fingerprint,
            ...(grouped.themeKey ? { themeKey: grouped.themeKey } : {}),
            sourceFingerprints: grouped.sourceFingerprints,
            type: grouped.type,
            status: 'PENDING',
            title: grouped.title,
            summary: grouped.summary,
            eventDate: eventDateValue,
            announcedAt: announcedAtValue,
            sourceName: grouped.sourceName,
            sourceUrl: grouped.sourceUrl,
            aiConfidence: grouped.aiConfidence,
            ...(updatesJson !== undefined ? { updates: updatesJson } : {}),
            suggestedAction: suggestedJson,
          },
        });
        newAlertsCount += 1;
        registerExistingRow({
          id: created.id,
          investmentId: grouped.investmentId,
          fingerprint: grouped.fingerprint,
          themeKey: grouped.themeKey,
          sourceFingerprints: grouped.sourceFingerprints,
          type: grouped.type,
          status: 'PENDING',
          title: grouped.title,
          summary: grouped.summary,
          eventDate: eventDateValue,
          announcedAt: announcedAtValue,
          sourceName: grouped.sourceName,
          sourceUrl: grouped.sourceUrl,
          aiConfidence: grouped.aiConfidence,
          updates: grouped.updates,
          suggestedAction: grouped.suggestedAction,
          notifiedAt: null,
          createdAt: now,
        });
      } else {
        // Refresh pending event details without clobbering notifiedAt or status.
        const mergedFingerprints = mergeFingerprints(
          existing.fingerprint,
          existing.sourceFingerprints,
          grouped.sourceFingerprints,
        );
        const existingUpdates = parseCorporateEventUpdates(existing.updates);
        const mergedUpdates =
          grouped.updates.length > 0
            ? mergeEventUpdates(existingUpdates, grouped.updates)
            : existingUpdates;
        const nextThemeKey = grouped.themeKey ?? existing.themeKey ?? null;

        await db.corporateEvent.update({
          where: { id: existing.id },
          data: {
            ...(nextThemeKey ? { themeKey: nextThemeKey } : {}),
            sourceFingerprints: mergedFingerprints,
            type: grouped.type,
            title: grouped.title,
            summary: grouped.summary,
            eventDate: eventDateValue,
            announcedAt: announcedAtValue,
            sourceName: grouped.sourceName,
            sourceUrl: grouped.sourceUrl,
            aiConfidence: grouped.aiConfidence,
            ...(mergedUpdates.length > 0
              ? { updates: mergedUpdates as unknown as Prisma.InputJsonValue }
              : {}),
            suggestedAction: suggestedJson,
          },
        });
        existing.themeKey = nextThemeKey;
        existing.sourceFingerprints = mergedFingerprints;
        existing.updates = mergedUpdates;
        registerExistingRow(existing);
      }
    }

    // Consolidate any legacy ungrouped PENDING events (e.g. multiple pre-existing alerts on the
    // same ticker/theme with themeKey === null) atomically so users don't keep duplicate cards.
    const tickerPendingGroupsToConsolidate: ExistingPendingCorporateEventContext[][] = [];
    for (const pendingList of pendingByInvestment.values()) {
      if (pendingList.length >= 2 && pendingList.some((item) => item.themeKey === null)) {
        tickerPendingGroupsToConsolidate.push(pendingList);
      }
    }

    const canDeletePending =
      typeof (db.corporateEvent as { deleteMany?: unknown }).deleteMany === 'function';
    if (tickerPendingGroupsToConsolidate.length > 0 && canDeletePending) {
      const consolidatePendingFn =
        options.consolidatePendingEventsImpl ?? consolidatePendingEventsWithGemini;
      const consolidation = await consolidatePendingFn(tickerPendingGroupsToConsolidate, {
        todayIso,
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        ...options.analyzeOptions,
      });
      limitations.push(...consolidation.limitations);

      const decisionById = new Map(consolidation.decisions.map((d) => [d.eventId, d]));

      for (const pendingList of tickerPendingGroupsToConsolidate) {
        const byTheme = new Map<string, ExistingPendingCorporateEventContext[]>();
        for (const item of pendingList) {
          const decision = decisionById.get(item.id);
          const resolvedKey =
            decision?.themeKey ?? item.themeKey ?? `evt-${item.id.slice(0, 12)}`;
          const bucket = byTheme.get(resolvedKey);
          const itemDate = item.eventDate ?? item.announcedAt?.slice(0, 10) ?? null;
          const bucketDate =
            bucket?.[0]?.eventDate ?? bucket?.[0]?.announcedAt?.slice(0, 10) ?? null;
          if (bucket && areDatesWithinThemeWindow(itemDate, bucketDate)) {
            bucket.push(item);
          } else if (!bucket) {
            byTheme.set(resolvedKey, [item]);
          } else {
            byTheme.set(`${resolvedKey}:${item.id.slice(0, 8)}`, [item]);
          }
        }

        for (const [themeKey, group] of byTheme.entries()) {
          if (group.length === 1) {
            const single = group[0];
            if (single && single.themeKey === null) {
              await db.corporateEvent.update({
                where: { id: single.id },
                data: { themeKey },
              });
            }
            continue;
          }

          // Sort oldest -> newest so survivor is stable and latest item supplies the headline.
          const sorted = [...group].sort((a, b) => {
            const da = a.eventDate ?? a.announcedAt?.slice(0, 10) ?? '';
            const dbDate = b.eventDate ?? b.announcedAt?.slice(0, 10) ?? '';
            if (da !== dbDate) return da.localeCompare(dbDate);
            return a.id.localeCompare(b.id);
          });

          const structuredItem = sorted.find(
            (e) =>
              e.suggestedAction?.orderType !== null &&
              e.suggestedAction?.orderType !== undefined,
          );
          const firstSorted = sorted[0];
          const lastSorted = sorted[sorted.length - 1];
          if (!firstSorted || !lastSorted) continue;
          const survivor = structuredItem ?? firstSorted;
          const redundantIds = sorted.filter((e) => e.id !== survivor.id).map((e) => e.id);
          const latestItem = lastSorted;
          const latestDecision = decisionById.get(latestItem.id);

          const mergedFingerprints = mergeFingerprints(
            ...sorted.map((e) => [e.fingerprint, ...e.sourceFingerprints]),
          );

          let mergedSources = survivor.sourceName;
          let latestEventDate = survivor.eventDate;
          let latestAnnouncedAt = survivor.announcedAt;
          let latestSourceUrl = latestItem.sourceUrl ?? survivor.sourceUrl;

          const existingUpdateEntries: CorporateEventUpdateEntry[] = [];
          const synthesizedUpdateEntries: CorporateEventUpdateEntry[] = [];

          for (const item of sorted) {
            mergedSources = mergeSourceNames(mergedSources, item.sourceName);
            latestEventDate = pickLatestIsoDate(latestEventDate, item.eventDate);
            latestAnnouncedAt = pickLatestIsoTimestamp(latestAnnouncedAt, item.announcedAt);
            if (!latestSourceUrl && item.sourceUrl) latestSourceUrl = item.sourceUrl;

            const dec = decisionById.get(item.id);
            if (item.updates.length > 0) {
              existingUpdateEntries.push(...item.updates);
            } else if (dec?.hasNewUpdate !== false) {
              const decUpdateSummary = dec?.updateSummary.trim() ?? '';
              synthesizedUpdateEntries.push({
                fingerprint: item.fingerprint,
                date: item.eventDate ?? item.announcedAt?.slice(0, 10) ?? null,
                title: item.title.slice(0, 300),
                summary: (decUpdateSummary.length > 0 ? decUpdateSummary : item.title).slice(0, 600),
                sourceName: item.sourceName.slice(0, 100),
                sourceUrl: item.sourceUrl,
                recordedAt: item.announcedAt ?? now.toISOString(),
              });
            }
          }

          const mergedUpdates = mergeEventUpdates(existingUpdateEntries, synthesizedUpdateEntries);
          const decTitle = latestDecision?.consolidatedTitle.trim() ?? '';
          const decSummary = latestDecision?.consolidatedSummary.trim() ?? '';
          const consolidatedTitle = (
            decTitle.length > 0
              ? decTitle
              : latestItem.title.trim().length > 0
                ? latestItem.title
                : survivor.title
          ).slice(0, 300);
          const consolidatedSummary = (
            decSummary.length > 0
              ? decSummary
              : latestItem.summary.trim().length > 0
                ? latestItem.summary
                : survivor.summary
          ).slice(0, 2000);

          const updatedComment = buildGroupedSuggestedComment(
            consolidatedTitle,
            consolidatedSummary,
            mergedUpdates,
            mergedSources,
            latestSourceUrl,
          );

          let mergedAction = survivor.suggestedAction ?? latestItem.suggestedAction;
          for (const item of sorted) {
            if (item === survivor || !item.suggestedAction) continue;
            mergedAction = mergeSuggestedActions(mergedAction, item.suggestedAction, {
              incomingIsStructured: item.aiConfidence === 'DETERMINISTIC',
              updatedComment,
            });
          }
          if (mergedAction) {
            const decReason = latestDecision?.importanceReason.trim() ?? '';
            const existingReason = mergedAction.importanceReason?.trim() ?? '';
            mergedAction = {
              ...mergedAction,
              suggestedComment: updatedComment,
              importanceReason:
                decReason.length > 0
                  ? decReason
                  : existingReason.length > 0
                    ? existingReason
                    : null,
            };
          }

          // Preserve notifiedAt when all merged legacy events were already notified
          // so consolidating duplicates never re-spams Telegram.
          const allNotified = sorted.every((item) => item.notifiedAt !== null);
          let preservedNotifiedAt: Date | null = null;
          if (allNotified) {
            const latestNotifiedIso = sorted.reduce<string | null>(
              (acc, item) => pickLatestIsoTimestamp(acc, item.notifiedAt),
              null,
            );
            preservedNotifiedAt = latestNotifiedIso ? new Date(latestNotifiedIso) : null;
          }

          const updatePayload = {
            themeKey,
            sourceFingerprints: mergedFingerprints,
            title: consolidatedTitle,
            summary: consolidatedSummary,
            eventDate: isoDateToUtcNoonOrNull(latestEventDate),
            announcedAt: latestAnnouncedAt ? new Date(latestAnnouncedAt) : null,
            sourceName: mergedSources,
            sourceUrl: latestSourceUrl,
            updates: mergedUpdates as unknown as Prisma.InputJsonValue,
            ...(mergedAction
              ? { suggestedAction: mergedAction as unknown as Prisma.InputJsonValue }
              : {}),
            notifiedAt: preservedNotifiedAt,
          };

          if (typeof db.$transaction === 'function') {
            await db.$transaction(async (tx) => {
              await tx.corporateEvent.update({
                where: { id: survivor.id },
                data: updatePayload,
              });
              await tx.corporateEvent.deleteMany({
                where: { id: { in: redundantIds }, status: 'PENDING' },
              });
            });
          } else {
            await db.corporateEvent.update({
              where: { id: survivor.id },
              data: updatePayload,
            });
            await db.corporateEvent.deleteMany({
              where: { id: { in: redundantIds }, status: 'PENDING' },
            });
          }
        }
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
        updates: parseCorporateEventUpdates(row.updates),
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
