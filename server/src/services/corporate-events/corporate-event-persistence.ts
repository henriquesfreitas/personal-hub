import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import type {
  CorporateEventSourceKey,
  CorporateEventType,
  CorporateEventUpdateEntry,
  ExistingPendingCorporateEventContext,
  MonitoredInvestmentTarget,
} from '../../types/corporate-event.js';
import { isoDateToUtcNoonOrNull } from '../../lib/date.js';
import {
  parseCorporateEventSuggestedAction,
  parseCorporateEventUpdates,
} from '../../validators/corporate-event-validator.js';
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
  pickMostSpecificEventType,
  seedInitialUpdateEntry,
} from './corporate-event-grouping.js';
import {
  consolidatePendingEventsWithGemini,
  type AnalyzeCorporateEventsOptions,
} from './gemini-corporate-event-analyzer.js';
import {
  hasSuggestedPortfolioMutation,
  isCriticalSeverityEventType,
  isDirectStockChangeEventType,
} from './action-guidance.js';
import type {
  DeduplicatedCandidate,
  prefilterAndDeduplicateCandidates,
} from './event-prefilter.js';

export interface ExistingCorporateEventRow {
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

export interface CorporateEventIndex {
  existingById: Map<string, ExistingCorporateEventRow>;
  existingByFingerprint: Map<string, ExistingCorporateEventRow>;
  pendingByInvestment: Map<string, ExistingPendingCorporateEventContext[]>;
  registerExistingRow: (row: ExistingCorporateEventRow) => void;
}

function toPendingContext(
  row: ExistingCorporateEventRow,
  ticker: string,
): ExistingPendingCorporateEventContext {
  return {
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
  };
}

/**
 * Fetches existing events matching incoming fingerprints (any status) AND active PENDING
 * events for monitored investments, returning lookup maps for deduplication and grouping.
 */
export async function loadExistingCorporateEventIndex(
  db: PrismaClient,
  targetIds: readonly string[],
  candidateFingerprints: readonly string[],
  targetsById: ReadonlyMap<string, MonitoredInvestmentTarget>,
): Promise<CorporateEventIndex> {
  const existingRows: ExistingCorporateEventRow[] =
    targetIds.length > 0
      ? await db.corporateEvent.findMany({
          where: {
            OR: [
              ...(candidateFingerprints.length > 0
                ? [
                    { fingerprint: { in: [...candidateFingerprints] } },
                    { sourceFingerprints: { hasSome: [...candidateFingerprints] } },
                  ]
                : []),
              { investmentId: { in: [...targetIds] }, status: 'PENDING' },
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

  return {
    existingById,
    existingByFingerprint,
    pendingByInvestment,
    registerExistingRow,
  };
}

/** Filters deduplicated candidates down to those requiring fresh Gemini/deterministic analysis. */
export function selectCandidatesToAnalyze(
  deduplicated: ReturnType<typeof prefilterAndDeduplicateCandidates>,
  existingByFingerprint: ReadonlyMap<string, ExistingCorporateEventRow>,
): ReturnType<typeof prefilterAndDeduplicateCandidates> {
  return deduplicated.filter((candidate) => {
    const existing = existingByFingerprint.get(candidate.fingerprint);
    if (!existing) return true;
    if (existing.status !== 'PENDING') return false;

    const isSecondaryFingerprint = existing.fingerprint !== candidate.fingerprint;
    if (isSecondaryFingerprint) return false;

    // Always retry primary KEYWORD_ONLY pending events (including grouped ones) so a later
    // healthy Gemini cycle upgrades them to full AI analysis or dismisses keyword false positives.
    if (existing.aiConfidence === 'KEYWORD_ONLY') {
      return true;
    }

    const absorbedCount = mergeFingerprints(
      existing.fingerprint,
      existing.sourceFingerprints,
    ).length;
    const parsedUpdates = parseCorporateEventUpdates(existing.updates);
    const isAlreadyGrouped = absorbedCount > 1 || parsedUpdates.length > 1;
    if (isAlreadyGrouped) return false;
    if (existing.aiConfidence) {
      if (existing.notifiedAt !== null) {
        return false;
      }
      // Informational LOW/MEDIUM events intentionally keep notifiedAt = null so they
      // stay silent on Telegram; skip re-analyzing them once actionSeverity is recorded.
      const parsedAction = parseCorporateEventSuggestedAction(existing.suggestedAction);
      if (parsedAction?.actionSeverity) {
        return false;
      }
    }
    return true;
  });
}

function inferSourceKeyFromPendingEvent(
  event: ExistingPendingCorporateEventContext,
): CorporateEventSourceKey {
  if (event.fingerprint.includes(':b3_fnet:')) return 'b3_fnet';
  if (event.fingerprint.includes(':cvm_ipe:')) return 'cvm_ipe';
  if (event.fingerprint.includes(':b3_supplement:')) return 'b3_supplement';
  if (event.fingerprint.includes(':yahoo_splits:')) return 'yahoo_splits';
  const lower = event.sourceName.toLowerCase();
  if (lower.includes('fnet')) return 'b3_fnet';
  if (lower.includes('yahoo')) return 'yahoo_splits';
  if (lower.includes('supplement')) return 'b3_supplement';
  return 'cvm_ipe';
}

function stripKeywordFallbackBoilerplate(summary: string): string {
  return summary
    .replace(
      /^Classificado apenas por palavras-chave \(análise por IA indisponível neste ciclo\)\.\s*/i,
      '',
    )
    .replace(
      /\n?Verifique no link da fonte o que pode mudar \(quantidade\/ticker, diluição, valores, datas e direitos do investidor\)\.\s*$/i,
      '',
    )
    .replace(/\nTrecho do documento:[\s\S]*$/i, '')
    .trim();
}

/**
 * Synthesizes retry candidates for existing PENDING `KEYWORD_ONLY` events that are no longer
 * returned by the 14-day source fetch window (or were grouped while AI failed), so a subsequent
 * healthy run can fetch their official filing document and upgrade them via Gemini.
 */
export function buildPendingKeywordOnlyRetryCandidates(
  pendingByInvestment: ReadonlyMap<string, readonly ExistingPendingCorporateEventContext[]>,
  alreadySelectedFingerprints: ReadonlySet<string>,
): DeduplicatedCandidate[] {
  const retries: DeduplicatedCandidate[] = [];

  for (const pendingList of pendingByInvestment.values()) {
    for (const pending of pendingList) {
      if (pending.aiConfidence !== 'KEYWORD_ONLY') continue;
      if (alreadySelectedFingerprints.has(pending.fingerprint)) continue;

      const mergedSources = pending.sourceName
        .split('+')
        .map((part) => part.trim())
        .filter(Boolean);
      const sourceName = mergedSources[0] ?? 'CVM Dados Abertos (IPE)';

      retries.push({
        fingerprint: pending.fingerprint,
        investmentId: pending.investmentId,
        ticker: pending.ticker,
        sourceKey: inferSourceKeyFromPendingEvent(pending),
        sourceName,
        sourceUrl: pending.sourceUrl,
        typeHint: null,
        isStructured: false,
        category: null,
        title: pending.title,
        rawDetails: stripKeywordFallbackBoilerplate(pending.summary) || pending.title,
        eventDate: pending.eventDate,
        announcedAt: pending.announcedAt,
        splitFactorHint: null,
        bonusRatioHint: null,
        bonusUnitCostHint: null,
        newTickerHint: null,
        externalProtocolId: null,
        mergedSources: mergedSources.length > 0 ? mergedSources : [sourceName],
      });
    }
  }

  return retries;
}

/**
 * Persists consolidated corporate-event decisions:
 * - Dismisses previously unnotified PENDING events that Gemini classified as noise
 * - Merges follow-up filings into existing same-theme PENDING events
 * - Creates new PENDING alerts or refreshes existing ones without overwriting decisions
 */
export async function persistConsolidatedCorporateEvents(
  db: PrismaClient,
  consolidated: ReturnType<typeof consolidateAnalyzedEvents>,
  index: CorporateEventIndex,
  now: Date,
): Promise<{ newAlertsCount: number }> {
  for (const ignored of consolidated.ignoredEvents) {
    const existing = index.existingByFingerprint.get(ignored.fingerprint);
    if (
      existing &&
      existing.status === 'PENDING' &&
      (existing.notifiedAt === null || existing.aiConfidence === 'KEYWORD_ONLY') &&
      ignored.aiConfidence !== 'KEYWORD_ONLY'
    ) {
      await db.corporateEvent.update({
        where: { id: existing.id },
        data: { status: 'DISMISSED', resolvedAt: new Date() },
      });
      existing.status = 'DISMISSED';
      if (existing.investmentId) {
        const list = index.pendingByInvestment.get(existing.investmentId);
        if (list) {
          index.pendingByInvestment.set(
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
      ? index.existingById.get(grouped.mergeTargetEventId)
      : undefined;

    // Case 1: Merge follow-up filing(s) into an existing PENDING event on the same ticker & theme.
    if (
      mergeTarget &&
      mergeTarget.status === 'PENDING' &&
      mergeTarget.fingerprint !== grouped.fingerprint
    ) {
      // If any incoming fingerprint already belongs to a separate PENDING row (e.g. a retried
      // KEYWORD_ONLY event that Gemini now merges into mergeTarget), absorb its fingerprints and
      // delete the redundant PENDING row atomically so it does not remain orphaned.
      const absorbedRowsById = new Map<string, ExistingCorporateEventRow>();
      for (const fp of grouped.sourceFingerprints) {
        const matched = index.existingByFingerprint.get(fp);
        if (matched && matched.status === 'PENDING' && matched.id !== mergeTarget.id) {
          absorbedRowsById.set(matched.id, matched);
        }
      }
      const absorbedRows = [...absorbedRowsById.values()];
      const absorbedIds = absorbedRows.map((row) => row.id);
      const canDeleteAbsorbed =
        absorbedIds.length > 0 &&
        typeof (db.corporateEvent as { deleteMany?: unknown }).deleteMany === 'function';

      const mergedFingerprints = mergeFingerprints(
        mergeTarget.fingerprint,
        mergeTarget.sourceFingerprints,
        grouped.sourceFingerprints,
        ...absorbedRows.map((row) => [row.fingerprint, ...(row.sourceFingerprints ?? [])]),
      );
      const nextThemeKey = grouped.themeKey ?? mergeTarget.themeKey ?? null;

      const applyMergeUpdate = async (
        updateData: Prisma.CorporateEventUpdateInput,
      ): Promise<void> => {
        if (canDeleteAbsorbed && typeof db.$transaction === 'function') {
          await db.$transaction(async (tx) => {
            await tx.corporateEvent.update({
              where: { id: mergeTarget.id },
              data: updateData,
            });
            await tx.corporateEvent.deleteMany({
              where: { id: { in: absorbedIds }, status: 'PENDING' },
            });
          });
        } else {
          await db.corporateEvent.update({
            where: { id: mergeTarget.id },
            data: updateData,
          });
          if (canDeleteAbsorbed) {
            await db.corporateEvent.deleteMany({
              where: { id: { in: absorbedIds }, status: 'PENDING' },
            });
          }
        }

        for (const absorbed of absorbedRows) {
          index.existingById.delete(absorbed.id);
          if (absorbed.investmentId) {
            const list = index.pendingByInvestment.get(absorbed.investmentId);
            if (list) {
              index.pendingByInvestment.set(
                absorbed.investmentId,
                list.filter((item) => item.id !== absorbed.id),
              );
            }
          }
        }
      };

      if (!grouped.hasNewUpdate) {
        // Pure companion/duplicate filing with no materially new development:
        // absorb fingerprints without resetting notifiedAt or duplicating updates.
        await applyMergeUpdate({
          sourceFingerprints: mergedFingerprints,
          ...(nextThemeKey && !mergeTarget.themeKey ? { themeKey: nextThemeKey } : {}),
          ...(!mergeTarget.sourceUrl && grouped.sourceUrl
            ? { sourceUrl: grouped.sourceUrl }
            : {}),
        });
        mergeTarget.sourceFingerprints = mergedFingerprints;
        mergeTarget.themeKey = nextThemeKey;
        index.registerExistingRow(mergeTarget);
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
      const mergedSources = mergeSourceNames(mergeTarget.sourceName ?? '', grouped.sourceName);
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
      const mergedType = mergeTarget.type
        ? pickMostSpecificEventType(mergeTarget.type, grouped.type)
        : grouped.type;
      const mergedSuggestedAction = mergeSuggestedActions(
        parseCorporateEventSuggestedAction(mergeTarget.suggestedAction),
        grouped.suggestedAction,
        {
          incomingIsStructured: grouped.isStructured,
          updatedComment,
          mergedType,
        },
      );

      const wasAlreadyNotified = mergeTarget.notifiedAt !== null;
      await applyMergeUpdate({
        themeKey: nextThemeKey,
        sourceFingerprints: mergedFingerprints,
        type: mergedType,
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
      });

      if (wasAlreadyNotified) {
        newAlertsCount += 1;
        mergeTarget.notifiedAt = null;
      }
      mergeTarget.themeKey = nextThemeKey;
      mergeTarget.sourceFingerprints = mergedFingerprints;
      mergeTarget.type = mergedType;
      mergeTarget.title = grouped.title;
      mergeTarget.summary = grouped.summary;
      mergeTarget.eventDate = isoDateToUtcNoonOrNull(latestEventDateIso);
      mergeTarget.announcedAt = latestAnnouncedIso ? new Date(latestAnnouncedIso) : null;
      mergeTarget.sourceName = mergedSources;
      mergeTarget.sourceUrl = latestSourceUrl;
      mergeTarget.aiConfidence = grouped.aiConfidence;
      mergeTarget.updates = mergedUpdates;
      mergeTarget.suggestedAction = mergedSuggestedAction;
      index.registerExistingRow(mergeTarget);
      continue;
    }

    const existing = index.existingByFingerprint.get(grouped.fingerprint);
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
      index.registerExistingRow({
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
      const priorFingerprints = mergeFingerprints(
        existing.fingerprint,
        existing.sourceFingerprints,
      );
      const mergedFingerprints = mergeFingerprints(
        priorFingerprints,
        grouped.sourceFingerprints,
      );
      // Skip redundant DB writes when a retried KEYWORD_ONLY event falls back to KEYWORD_ONLY
      // again with no newly absorbed fingerprints.
      if (
        existing.aiConfidence === 'KEYWORD_ONLY' &&
        grouped.aiConfidence === 'KEYWORD_ONLY' &&
        mergedFingerprints.length === priorFingerprints.length
      ) {
        continue;
      }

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
      existing.type = grouped.type;
      existing.title = grouped.title;
      existing.summary = grouped.summary;
      existing.eventDate = eventDateValue;
      existing.announcedAt = announcedAtValue;
      existing.sourceName = grouped.sourceName;
      existing.sourceUrl = grouped.sourceUrl;
      existing.aiConfidence = grouped.aiConfidence;
      existing.updates = mergedUpdates;
      existing.suggestedAction = grouped.suggestedAction;
      index.registerExistingRow(existing);
    }
  }

  return { newAlertsCount };
}

/**
 * Consolidates legacy ungrouped PENDING events (multiple alerts on the same ticker/theme
 * with `themeKey === null`) atomically so users do not keep duplicate cards.
 */
export async function consolidateLegacyPendingEvents(
  db: PrismaClient,
  pendingByInvestment: ReadonlyMap<string, ExistingPendingCorporateEventContext[]>,
  options: {
    todayIso: string;
    now: Date;
    fetchImpl?: typeof fetch;
    consolidatePendingEventsImpl?: typeof consolidatePendingEventsWithGemini;
    analyzeOptions?: AnalyzeCorporateEventsOptions;
  },
): Promise<{ limitations: string[] }> {
  const tickerPendingGroupsToConsolidate: ExistingPendingCorporateEventContext[][] = [];
  for (const pendingList of pendingByInvestment.values()) {
    if (pendingList.length >= 2 && pendingList.some((item) => item.themeKey === null)) {
      tickerPendingGroupsToConsolidate.push(pendingList);
    }
  }

  const canDeletePending =
    typeof (db.corporateEvent as { deleteMany?: unknown }).deleteMany === 'function';
  if (tickerPendingGroupsToConsolidate.length === 0 || !canDeletePending) {
    return { limitations: [] };
  }

  const consolidatePendingFn =
    options.consolidatePendingEventsImpl ?? consolidatePendingEventsWithGemini;
  const consolidation = await consolidatePendingFn(tickerPendingGroupsToConsolidate, {
    todayIso: options.todayIso,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...options.analyzeOptions,
  });

  const decisionById = new Map(consolidation.decisions.map((d) => [d.eventId, d]));

  for (const pendingList of tickerPendingGroupsToConsolidate) {
    const byTheme = new Map<string, ExistingPendingCorporateEventContext[]>();
    for (const item of pendingList) {
      const decision = decisionById.get(item.id);
      const resolvedKey = decision?.themeKey ?? item.themeKey ?? `evt-${item.id.slice(0, 12)}`;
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
          e.suggestedAction?.orderType !== null && e.suggestedAction?.orderType !== undefined,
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
            recordedAt: item.announcedAt ?? options.now.toISOString(),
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
      const mergedLegacyType = sorted.reduce<CorporateEventType>(
        (acc, item) => pickMostSpecificEventType(acc, item.type),
        survivor.type,
      );
      for (const item of sorted) {
        if (item === survivor || !item.suggestedAction) continue;
        mergedAction = mergeSuggestedActions(mergedAction, item.suggestedAction, {
          incomingIsStructured: item.aiConfidence === 'DETERMINISTIC',
          updatedComment,
          mergedType: mergedLegacyType,
        });
      }
      if (mergedAction) {
        const decReason = latestDecision?.importanceReason.trim() ?? '';
        const existingReason = mergedAction.importanceReason?.trim() ?? '';
        const decActionSummary = latestDecision?.actionSummary.trim() ?? '';
        const existingActionSummary = mergedAction.actionSummary?.trim() ?? '';
        const decStockSummary = latestDecision?.stockChangeSummary.trim() ?? '';
        const existingStockSummary = mergedAction.stockChangeSummary?.trim() ?? '';
        const hasMutation = hasSuggestedPortfolioMutation(mergedAction);
        const isCritical = isCriticalSeverityEventType(
          mergedLegacyType,
          Boolean(mergedAction.alreadyAppliedOrderId),
        );
        const isDirectStockChange = isDirectStockChangeEventType(mergedLegacyType);
        const mergedSeverity =
          hasMutation || isCritical
            ? 'HIGH'
            : (latestDecision?.actionSeverity ?? mergedAction.actionSeverity ?? null);
        const mergedStockChange =
          hasMutation || isDirectStockChange
            ? 'LIKELY'
            : (latestDecision?.stockChangeLikelihood ??
              mergedAction.stockChangeLikelihood ??
              null);
        // Gemini pending-consolidation input omits suggestedAction, so preserve any
        // existing mutation/HIGH actionSummary instead of replacing it with an uninformed one.
        const preserveExistingSummary =
          existingActionSummary.length > 0 &&
          (hasMutation ||
            (mergedSeverity === 'HIGH' &&
              mergedAction.actionSeverity === 'HIGH' &&
              latestDecision?.actionSeverity !== 'HIGH'));
        const preserveExistingStockSummary =
          existingStockSummary.length > 0 &&
          (hasMutation ||
            (mergedStockChange === 'LIKELY' &&
              mergedAction.stockChangeLikelihood === 'LIKELY' &&
              latestDecision?.stockChangeLikelihood !== 'LIKELY'));
        mergedAction = {
          ...mergedAction,
          suggestedComment: updatedComment,
          importanceReason:
            decReason.length > 0
              ? decReason
              : existingReason.length > 0
                ? existingReason
                : null,
          actionSeverity: mergedSeverity,
          actionSummary: preserveExistingSummary
            ? existingActionSummary
            : decActionSummary.length > 0
              ? decActionSummary
              : existingActionSummary.length > 0
                ? existingActionSummary
                : null,
          stockChangeLikelihood: mergedStockChange,
          stockChangeSummary: preserveExistingStockSummary
            ? existingStockSummary
            : decStockSummary.length > 0
              ? decStockSummary
              : existingStockSummary.length > 0
                ? existingStockSummary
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

  return { limitations: consolidation.limitations };
}
