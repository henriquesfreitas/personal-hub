import type {
  CorporateEventActionSeverity,
  CorporateEventSuggestedAction,
  CorporateEventType,
  CorporateEventUpdateEntry,
  ExistingPendingCorporateEventContext,
} from '../../types/corporate-event.js';
import {
  getHigherSeverity,
  getHigherStockChangeLikelihood,
  hasSuggestedPortfolioMutation,
  isCriticalSeverityEventType,
  isDirectStockChangeEventType,
} from './action-guidance.js';
import {
  calendarDaysDiff,
  hasBonusShareKeyword,
  hasFundOrCompanyLiquidationKeyword,
  normalizeText,
} from './event-prefilter.js';

const MAX_EVENT_UPDATES = 20;
const THEME_MERGE_WINDOW_DAYS = 60;

const GENERIC_THEME_KEYS = new Set([
  'other',
  'evento',
  'event',
  'fato-relevante',
  'material-fact',
  'comunicado',
  'comunicado-ao-mercado',
  'aviso',
  'aviso-aos-acionistas',
  'aviso-aos-cotistas',
  'assembleia',
  'voting',
  'votacao',
  'outro',
  'geral',
]);

const THEME_KEY_STOP_WORDS = new Set(['de', 'da', 'do', 'das', 'dos', 'e', 'a', 'o', 'as', 'os']);

/**
 * Normalizes a theme slug to lowercase ASCII kebab-case (stripping common Portuguese
 * connector stop-words) so minor LLM formatting variations ("Oferta Pública de Ações"
 * vs "oferta-publica-acoes") converge cleanly.
 * Returns null for empty or overly generic slugs that would over-group unrelated filings.
 */
export function normalizeThemeKey(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const tokens = normalizeText(raw)
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0 && !THEME_KEY_STOP_WORDS.has(token));

  const ascii = tokens.join('-').slice(0, 80).replace(/-+$/g, '');

  if (ascii.length < 3 || GENERIC_THEME_KEYS.has(ascii)) {
    return null;
  }
  return ascii;
}

/**
 * Deterministic fallback theme-key classifier used when Gemini is unavailable
 * or omits a themeKey. Only returns a key for clearly identifiable multi-filing
 * corporate themes so unrelated generic filings are never falsely merged.
 */
export function inferDeterministicThemeKey(
  type: CorporateEventType,
  title: string,
  category?: string | null,
  rawDetails?: string | null,
): string | null {
  const combined = normalizeText(`${category ?? ''} ${title} ${rawDetails ?? ''}`);

  if (
    type === 'OPA_DELISTING' ||
    /\boferta publica de aquisicao\b|\bopa\b|\bfechamento de capital\b|\bcancelamento de registro\b|\bdeslistagem\b/.test(
      combined,
    )
  ) {
    return 'opa-deslistagem';
  }

  if (
    /\boferta publica\b|\bfollow[\s-]?on\b|\bdistribuicao publica(?: primaria| secundaria)? de (?:acoes|units|cotas)\b/.test(
      combined,
    )
  ) {
    return 'oferta-publica-acoes';
  }

  if (
    type === 'INCORPORATION' ||
    /\bincorporacao\b|\bfusao\b|\bmerger\b|\bcombinacao de negocios\b|\breorganizacao societaria\b|\breestruturacao societaria\b/.test(
      combined,
    )
  ) {
    return 'reorganizacao-societaria';
  }

  if (type === 'SPLIT' || /\bdesdobramento\b|\bsplit\b/.test(combined)) {
    return 'desdobramento';
  }

  if (type === 'REVERSE_SPLIT' || /\bgrupamento\b|\binplit\b|\breverse[\s-]?split\b/.test(combined)) {
    return 'grupamento';
  }

  if (type === 'BONUS' || hasBonusShareKeyword(combined)) {
    return 'bonificacao';
  }

  if (
    type === 'SUBSCRIPTION' ||
    /\bsubscricao\b|\bdireito de preferencia\b|\baumento de capital\b|\bemissao de (?:novas )?cotas\b/.test(
      combined,
    )
  ) {
    return 'subscricao-emissao';
  }

  if (type === 'SPIN_OFF' || /\bcisao\b|\bspin[\s-]?off\b/.test(combined)) {
    return 'cisao';
  }

  if (
    type === 'TICKER_CHANGE' ||
    /\bmudanca de ticker\b|\balteracao de codigo de negociacao\b|\bcodigo de negociacao\b|\bconversao de acoes\b|\bmigracao de segmento\b/.test(
      combined,
    )
  ) {
    return 'mudanca-ticker';
  }

  if (type === 'AMORTIZATION' || /\bamortizacao\b|\breducao de capital\b/.test(combined)) {
    return 'amortizacao';
  }

  if (/\brecuperacao judicial\b|\bfalencia\b/.test(combined)) {
    return 'recuperacao-judicial';
  }

  if (hasFundOrCompanyLiquidationKeyword(combined)) {
    return 'liquidacao-fundo';
  }

  if (
    /\b(?:troca|substituicao) (?:do |de )?(?:gestor|administrador)\b|\btaxa de (?:administracao|performance|gestao)\b|\bpolitica de investimento\b/.test(
      combined,
    )
  ) {
    return 'gestao-fii';
  }

  return null;
}

/** Merges `' + '`-delimited source names without duplicates, capped at 100 chars. */
export function mergeSourceNames(existing: string, incoming: string): string {
  const seen = new Set<string>();
  const parts: string[] = [];

  for (const raw of `${existing} + ${incoming}`.split('+')) {
    const clean = raw.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    parts.push(clean);
  }

  return parts.join(' + ').slice(0, 100);
}

/** Builds a deduplicated array of non-empty fingerprints. */
export function mergeFingerprints(
  ...sources: readonly (string | readonly string[] | null | undefined)[]
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const source of sources) {
    if (!source) continue;
    const list = typeof source === 'string' ? [source] : source;
    for (const fp of list) {
      const clean = fp.trim();
      if (!clean || seen.has(clean)) continue;
      seen.add(clean);
      result.push(clean);
    }
  }

  return result;
}

/** Returns the later ISO YYYY-MM-DD date when both exist, or the non-null date. */
export function pickLatestIsoDate(a: string | null, b: string | null): string | null {
  if (a && b) return a >= b ? a : b;
  return a ?? b;
}

/** Returns the later ISO timestamp when both exist, or the non-null timestamp. */
export function pickLatestIsoTimestamp(a: string | null, b: string | null): string | null {
  if (a && b) {
    const ta = Date.parse(a);
    const tb = Date.parse(b);
    if (!Number.isNaN(ta) && !Number.isNaN(tb)) {
      return ta >= tb ? a : b;
    }
    return a >= b ? a : b;
  }
  return a ?? b;
}

export function areDatesWithinThemeWindow(
  dateA: string | null,
  dateB: string | null,
  windowDays: number = THEME_MERGE_WINDOW_DAYS,
): boolean {
  if (!dateA || !dateB) return true;
  return calendarDaysDiff(dateA, dateB) <= windowDays;
}

function compareUpdateEntriesDesc(
  a: CorporateEventUpdateEntry,
  b: CorporateEventUpdateEntry,
): number {
  const dateA = a.date ?? a.recordedAt.slice(0, 10);
  const dateB = b.date ?? b.recordedAt.slice(0, 10);
  if (dateA !== dateB) return dateB.localeCompare(dateA);
  if (a.recordedAt !== b.recordedAt) return b.recordedAt.localeCompare(a.recordedAt);
  return a.fingerprint.localeCompare(b.fingerprint);
}

/**
 * Merges update timelines newest-first, deduplicating by fingerprint and by
 * normalized `(date, summary)` so identical companion filings never produce duplicate bullets.
 */
export function mergeEventUpdates(
  existing: readonly CorporateEventUpdateEntry[],
  incoming: readonly CorporateEventUpdateEntry[],
  maxEntries: number = MAX_EVENT_UPDATES,
): CorporateEventUpdateEntry[] {
  const byFingerprint = new Map<string, CorporateEventUpdateEntry>();
  const byDateAndText = new Set<string>();
  const combined = [...incoming, ...existing].sort(compareUpdateEntriesDesc);
  const result: CorporateEventUpdateEntry[] = [];

  for (const entry of combined) {
    const cleanText = (entry.summary.trim() || entry.title.trim()).slice(0, 600);
    if (!cleanText) continue;

    if (byFingerprint.has(entry.fingerprint)) {
      continue;
    }

    const dedupeKey = `${entry.date ?? ''}|${normalizeText(cleanText)}`;
    if (byDateAndText.has(dedupeKey)) {
      continue;
    }

    const normalizedEntry: CorporateEventUpdateEntry = {
      fingerprint: entry.fingerprint,
      date: entry.date,
      title: entry.title.trim().slice(0, 300),
      summary: cleanText,
      sourceName: entry.sourceName.trim().slice(0, 100),
      sourceUrl: entry.sourceUrl,
      recordedAt: entry.recordedAt,
    };

    byFingerprint.set(entry.fingerprint, normalizedEntry);
    byDateAndText.add(dedupeKey);
    result.push(normalizedEntry);
    if (result.length >= maxEntries) break;
  }

  return result;
}

/**
 * Seeds an initial update entry from a previously single-filing event when its first
 * follow-up update arrives so the user sees both the initial event and what changed.
 */
export function seedInitialUpdateEntry(event: {
  fingerprint: string;
  eventDate: string | null;
  announcedAt: string | null;
  title: string;
  summary: string;
  sourceName: string;
  sourceUrl: string | null;
  recordedAt?: string | null;
}): CorporateEventUpdateEntry {
  const conciseSummary =
    event.summary.trim().length > 0 && event.summary.trim().length <= 320
      ? event.summary.trim()
      : event.title.trim();

  return {
    fingerprint: event.fingerprint,
    date: event.eventDate ?? event.announcedAt?.slice(0, 10) ?? null,
    title: event.title.trim().slice(0, 300),
    summary: conciseSummary.slice(0, 600),
    sourceName: event.sourceName.trim().slice(0, 100),
    sourceUrl: event.sourceUrl,
    recordedAt: event.recordedAt ?? event.announcedAt ?? new Date().toISOString(),
  };
}

/** Builds a concise suggested ticker comment reflecting a grouped event and its updates. */
export function buildGroupedSuggestedComment(
  title: string,
  summary: string,
  updates: readonly CorporateEventUpdateEntry[],
  sourceName: string,
  sourceUrl: string | null,
): string {
  const lines: string[] = [];
  const latestDate = updates[0]?.date ?? null;
  lines.push(latestDate ? `[${latestDate}] ${title}` : title);

  if (summary.trim()) {
    lines.push(summary.trim());
  }

  if (updates.length > 1) {
    lines.push('Atualizações:');
    for (const update of updates.slice(0, 5)) {
      const datePrefix = update.date ? `[${update.date}] ` : '';
      lines.push(`- ${datePrefix}${update.summary || update.title}`);
    }
  }

  const sourceLine = sourceUrl ? `Fonte: ${sourceName} (${sourceUrl})` : `Fonte: ${sourceName}`;
  lines.push(sourceLine);
  return lines.join('\n').slice(0, 10_000);
}

/**
 * Merges an incoming suggestedAction with an existing event's suggestedAction while
 * preserving authoritative numeric/structured actions (e.g. Yahoo/B3 SPLIT or BONUS)
 * when an unstructured follow-up filing arrives.
 */
export function mergeSuggestedActions(
  existing: CorporateEventSuggestedAction | null,
  incoming: CorporateEventSuggestedAction,
  options: {
    incomingIsStructured: boolean;
    updatedComment: string;
    mergedType?: CorporateEventType;
  },
): CorporateEventSuggestedAction {
  if (!existing) {
    return {
      ...incoming,
      suggestedComment: options.updatedComment || incoming.suggestedComment,
    };
  }

  const existingHasOrder = existing.orderType !== null || existing.applyOrder;
  const incomingHasOrder = incoming.orderType !== null || incoming.applyOrder;
  const preferExistingOrder = existingHasOrder && (!incomingHasOrder || !options.incomingIsStructured);

  const existingHasTargets = existing.adjustTargets && existing.targetFactor !== null;
  const incomingHasTargets = incoming.adjustTargets && incoming.targetFactor !== null;
  const preferExistingTargets =
    existingHasTargets && (!incomingHasTargets || !options.incomingIsStructured);

  const existingHasRename = existing.renameTicker && existing.newTicker !== null;
  const incomingHasRename = incoming.renameTicker && incoming.newTicker !== null;
  const preferExistingRename = existingHasRename && !incomingHasRename;

  const merged: CorporateEventSuggestedAction = {
    applyOrder: preferExistingOrder ? existing.applyOrder : incoming.applyOrder,
    orderType: preferExistingOrder ? existing.orderType : incoming.orderType,
    splitFactor: preferExistingOrder
      ? existing.splitFactor
      : (incoming.splitFactor ?? existing.splitFactor),
    bonusRatio: preferExistingOrder
      ? existing.bonusRatio
      : (incoming.bonusRatio ?? existing.bonusRatio),
    bonusQuantity: preferExistingOrder
      ? existing.bonusQuantity
      : (incoming.bonusQuantity ?? existing.bonusQuantity),
    bonusUnitCost: preferExistingOrder
      ? (existing.bonusUnitCost ?? incoming.bonusUnitCost)
      : (incoming.bonusUnitCost ?? existing.bonusUnitCost),
    orderDate: preferExistingOrder
      ? (existing.orderDate ?? incoming.orderDate)
      : (incoming.orderDate ?? existing.orderDate),
    adjustTargets: preferExistingTargets ? existing.adjustTargets : incoming.adjustTargets,
    targetFactor: preferExistingTargets
      ? existing.targetFactor
      : (incoming.targetFactor ?? existing.targetFactor),
    renameTicker: preferExistingRename ? existing.renameTicker : incoming.renameTicker,
    newTicker: preferExistingRename ? existing.newTicker : (incoming.newTicker ?? existing.newTicker),
    suggestedComment: options.updatedComment || incoming.suggestedComment || existing.suggestedComment,
    importanceReason: incoming.importanceReason ?? existing.importanceReason ?? null,
    actionSeverity: null,
    actionSummary: null,
    stockChangeLikelihood: null,
    stockChangeSummary: null,
    alreadyAppliedOrderId: incoming.alreadyAppliedOrderId ?? existing.alreadyAppliedOrderId,
    alreadyAppliedOrderSummary:
      incoming.alreadyAppliedOrderSummary ?? existing.alreadyAppliedOrderSummary,
  };

  const mergedHasMutation = hasSuggestedPortfolioMutation(merged);
  const isCriticalMergedType = options.mergedType
    ? isCriticalSeverityEventType(options.mergedType, Boolean(merged.alreadyAppliedOrderId))
    : false;

  let resolvedSeverity: CorporateEventActionSeverity | null =
    mergedHasMutation || isCriticalMergedType
      ? 'HIGH'
      : (incoming.actionSeverity ?? existing.actionSeverity ?? null);
  if (
    !mergedHasMutation &&
    !isCriticalMergedType &&
    (preferExistingOrder || preferExistingTargets || preferExistingRename)
  ) {
    resolvedSeverity = getHigherSeverity(existing.actionSeverity, incoming.actionSeverity);
  }

  const incomingSummary = incoming.actionSummary?.trim() ?? '';
  const existingSummary = existing.actionSummary?.trim() ?? '';
  const preferExistingSummary =
    existingSummary.length > 0 &&
    ((mergedHasMutation && !hasSuggestedPortfolioMutation(incoming)) ||
      (resolvedSeverity === 'HIGH' &&
        existing.actionSeverity === 'HIGH' &&
        incoming.actionSeverity !== 'HIGH'));

  merged.actionSeverity = resolvedSeverity;
  merged.actionSummary = preferExistingSummary
    ? existingSummary
    : incomingSummary || existingSummary || null;

  const isDirectStockChange = options.mergedType
    ? isDirectStockChangeEventType(options.mergedType)
    : false;
  let resolvedStockChange =
    mergedHasMutation || isDirectStockChange
      ? ('LIKELY' as const)
      : (incoming.stockChangeLikelihood ?? existing.stockChangeLikelihood ?? null);
  if (
    !mergedHasMutation &&
    !isDirectStockChange &&
    (preferExistingOrder || preferExistingTargets || preferExistingRename)
  ) {
    resolvedStockChange = getHigherStockChangeLikelihood(
      existing.stockChangeLikelihood,
      incoming.stockChangeLikelihood,
    );
  }
  const incomingStockSummary = incoming.stockChangeSummary?.trim() ?? '';
  const existingStockSummary = existing.stockChangeSummary?.trim() ?? '';
  const preferExistingStockSummary =
    existingStockSummary.length > 0 &&
    ((mergedHasMutation && !hasSuggestedPortfolioMutation(incoming)) ||
      (resolvedStockChange === 'LIKELY' &&
        existing.stockChangeLikelihood === 'LIKELY' &&
        incoming.stockChangeLikelihood !== 'LIKELY'));

  merged.stockChangeLikelihood = resolvedStockChange;
  merged.stockChangeSummary = preferExistingStockSummary
    ? existingStockSummary
    : incomingStockSummary || existingStockSummary || null;

  return merged;
}

export interface GroupableAnalyzedEvent {
  fingerprint: string;
  investmentId: string;
  isImportant: boolean;
  isStructured?: boolean;
  type: CorporateEventType;
  title: string;
  summary: string;
  eventDate: string | null;
  announcedAt: string | null;
  sourceName: string;
  sourceUrl: string | null;
  aiConfidence: string;
  themeKey?: string | null;
  mergeIntoEventId?: string | null;
  updateSummary?: string;
  hasNewUpdate?: boolean;
  suggestedAction: CorporateEventSuggestedAction;
}

export interface ConsolidatedAnalyzedEvent {
  fingerprint: string;
  investmentId: string;
  mergeTargetEventId: string | null;
  themeKey: string | null;
  sourceFingerprints: string[];
  hasNewUpdate: boolean;
  isStructured: boolean;
  type: CorporateEventType;
  title: string;
  summary: string;
  eventDate: string | null;
  announcedAt: string | null;
  sourceName: string;
  sourceUrl: string | null;
  aiConfidence: string;
  updates: CorporateEventUpdateEntry[];
  suggestedAction: CorporateEventSuggestedAction;
}

export interface ConsolidatedEventBatch {
  ignoredEvents: GroupableAnalyzedEvent[];
  groupedEvents: ConsolidatedAnalyzedEvent[];
}

function compareChronologicalAsc(a: GroupableAnalyzedEvent, b: GroupableAnalyzedEvent): number {
  const dateA = a.eventDate ?? a.announcedAt?.slice(0, 10) ?? '';
  const dateB = b.eventDate ?? b.announcedAt?.slice(0, 10) ?? '';
  if (dateA !== dateB) return dateA.localeCompare(dateB);
  const annA = a.announcedAt ?? '';
  const annB = b.announcedAt ?? '';
  if (annA !== annB) return annA.localeCompare(annB);
  // On identical timestamps, prefer substantive updates over redundant companion filings.
  const aMeaningful = a.hasNewUpdate !== false ? 0 : 1;
  const bMeaningful = b.hasNewUpdate !== false ? 0 : 1;
  if (aMeaningful !== bMeaningful) return aMeaningful - bMeaningful;
  return a.fingerprint.localeCompare(b.fingerprint);
}

const SPECIFIC_TYPE_PRIORITY: Readonly<Record<CorporateEventType, number>> = {
  SPLIT: 10,
  REVERSE_SPLIT: 10,
  BONUS: 10,
  TICKER_CHANGE: 9,
  INCORPORATION: 9,
  SPIN_OFF: 9,
  OPA_DELISTING: 9,
  SUBSCRIPTION: 8,
  AMORTIZATION: 8,
  VOTING: 5,
  MATERIAL_FACT: 4,
  OTHER: 1,
};

export function pickMostSpecificEventType(
  current: CorporateEventType,
  candidate: CorporateEventType,
): CorporateEventType {
  return SPECIFIC_TYPE_PRIORITY[candidate] > SPECIFIC_TYPE_PRIORITY[current] ? candidate : current;
}

function findMatchingPendingTarget(
  item: GroupableAnalyzedEvent,
  resolvedThemeKey: string | null,
  pendingForInvestment: readonly ExistingPendingCorporateEventContext[],
): ExistingPendingCorporateEventContext | null {
  if (item.mergeIntoEventId) {
    const byId = pendingForInvestment.find((p) => p.id === item.mergeIntoEventId);
    if (byId) return byId;
  }

  if (resolvedThemeKey) {
    const itemDate = item.eventDate ?? item.announcedAt?.slice(0, 10) ?? null;
    for (const pending of pendingForInvestment) {
      const pendingTheme =
        normalizeThemeKey(pending.themeKey) ??
        inferDeterministicThemeKey(pending.type, pending.title, null, pending.summary);
      if (pendingTheme !== resolvedThemeKey) continue;
      const pendingDate = pending.eventDate ?? pending.announcedAt?.slice(0, 10) ?? null;
      if (areDatesWithinThemeWindow(itemDate, pendingDate)) {
        return pending;
      }
    }
  }

  return null;
}

/**
 * Consolidates same-ticker, same-theme analyzed events within a single run and links
 * follow-up filings to matching existing PENDING events so only one grouped alert exists
 * per ticker theme with a concise incremental updates timeline.
 */
export function consolidateAnalyzedEvents(
  events: readonly GroupableAnalyzedEvent[],
  options: {
    nowIso?: string;
    existingPendingByInvestment?: ReadonlyMap<
      string,
      readonly ExistingPendingCorporateEventContext[]
    >;
  } = {},
): ConsolidatedEventBatch {
  const nowIso = options.nowIso ?? new Date().toISOString();
  const pendingByInv = options.existingPendingByInvestment;

  const ignoredEvents: GroupableAnalyzedEvent[] = [];
  const groups = new Map<
    string,
    {
      mergeTargetEventId: string | null;
      themeKey: string | null;
      items: GroupableAnalyzedEvent[];
    }
  >();

  for (const item of events) {
    if (!item.isImportant) {
      ignoredEvents.push(item);
      continue;
    }

    const resolvedThemeKey =
      normalizeThemeKey(item.themeKey) ??
      inferDeterministicThemeKey(item.type, item.title, null, item.summary);

    const pendingForInv = pendingByInv?.get(item.investmentId) ?? [];
    const matchedPending = findMatchingPendingTarget(item, resolvedThemeKey, pendingForInv);

    let groupKey: string;
    let mergeTargetEventId: string | null = null;
    let effectiveThemeKey = resolvedThemeKey;

    if (matchedPending) {
      mergeTargetEventId = matchedPending.id;
      effectiveThemeKey =
        resolvedThemeKey ??
        normalizeThemeKey(matchedPending.themeKey) ??
        inferDeterministicThemeKey(matchedPending.type, matchedPending.title, null, matchedPending.summary);
      groupKey = `existing:${matchedPending.id}`;
    } else if (resolvedThemeKey) {
      // Check if an existing new group for this (investmentId, themeKey) is within the theme window.
      const candidateKey = `theme:${item.investmentId}:${resolvedThemeKey}`;
      const existingGroup = groups.get(candidateKey);
      const itemDate = item.eventDate ?? item.announcedAt?.slice(0, 10) ?? null;
      const existingDate =
        existingGroup?.items[0]?.eventDate ??
        existingGroup?.items[0]?.announcedAt?.slice(0, 10) ??
        null;
      if (!existingGroup || areDatesWithinThemeWindow(itemDate, existingDate)) {
        groupKey = candidateKey;
      } else {
        groupKey = `single:${item.fingerprint}`;
      }
    } else {
      groupKey = `single:${item.fingerprint}`;
    }

    const existing = groups.get(groupKey);
    if (existing) {
      existing.items.push(item);
      if (!existing.themeKey && effectiveThemeKey) {
        existing.themeKey = effectiveThemeKey;
      }
    } else {
      groups.set(groupKey, {
        mergeTargetEventId,
        themeKey: effectiveThemeKey,
        items: [item],
      });
    }
  }

  const groupedEvents: ConsolidatedAnalyzedEvent[] = [];

  for (const group of groups.values()) {
    const sorted = [...group.items].sort(compareChronologicalAsc);
    const earliest = sorted[0];
    const lastSorted = sorted[sorted.length - 1];
    if (!earliest || !lastSorted) continue;
    const meaningfulUpdates = sorted.filter((item) => item.hasNewUpdate !== false);
    const headline = meaningfulUpdates[meaningfulUpdates.length - 1] ?? lastSorted;
    const hasNewUpdate = meaningfulUpdates.length > 0;
    const isStructuredGroup = sorted.some((item) => item.isStructured === true);

    const sourceFingerprints = mergeFingerprints(sorted.map((item) => item.fingerprint));

    let mergedSources = earliest.sourceName;
    let mergedType = earliest.type;
    let latestEventDate = earliest.eventDate;
    let latestAnnouncedAt = earliest.announcedAt;
    let latestSourceUrl = headline.sourceUrl;

    for (const item of sorted) {
      mergedSources = mergeSourceNames(mergedSources, item.sourceName);
      mergedType = pickMostSpecificEventType(mergedType, item.type);
      latestEventDate = pickLatestIsoDate(latestEventDate, item.eventDate);
      latestAnnouncedAt = pickLatestIsoTimestamp(latestAnnouncedAt, item.announcedAt);
      if (!latestSourceUrl && item.sourceUrl) {
        latestSourceUrl = item.sourceUrl;
      }
    }

    // Build incremental updates only for items that actually introduce new info.
    const rawUpdateEntries: CorporateEventUpdateEntry[] = meaningfulUpdates.map((item) => {
      const updateText = item.updateSummary?.trim()
        ? item.updateSummary.trim()
        : item.summary.trim().length > 0 && item.summary.trim().length <= 320
          ? item.summary.trim()
          : item.title.trim();

      return {
        fingerprint: item.fingerprint,
        date: item.eventDate ?? item.announcedAt?.slice(0, 10) ?? null,
        title: item.title.trim().slice(0, 300),
        summary: updateText.slice(0, 600),
        sourceName: item.sourceName.trim().slice(0, 100),
        sourceUrl: item.sourceUrl,
        recordedAt: nowIso,
      };
    });

    const updates = mergeEventUpdates([], rawUpdateEntries);

    // Preserve structured suggestion fields if any item in the group was structured.
    const structuredFirst = sorted.find((item) => item.isStructured === true);
    let mergedAction = structuredFirst
      ? structuredFirst.suggestedAction
      : headline.suggestedAction;

    // Only merge substantive updates (or items carrying mutations) so redundant
    // companion filings (hasNewUpdate === false) never downgrade actionSeverity/summary.
    const mergeCandidates = meaningfulUpdates.length > 0 ? meaningfulUpdates : sorted;
    for (const item of sorted) {
      if (item === structuredFirst) continue;
      if (
        !mergeCandidates.includes(item) &&
        !hasSuggestedPortfolioMutation(item.suggestedAction)
      ) {
        continue;
      }
      mergedAction = mergeSuggestedActions(mergedAction, item.suggestedAction, {
        incomingIsStructured: item.isStructured === true,
        updatedComment: item.suggestedAction.suggestedComment,
        mergedType,
      });
    }

    const updatedComment =
      updates.length > 1
        ? buildGroupedSuggestedComment(
            headline.title,
            headline.summary,
            updates,
            mergedSources,
            latestSourceUrl,
          )
        : headline.suggestedAction.suggestedComment;

    const enforcedSeverity =
      hasSuggestedPortfolioMutation(mergedAction) ||
      isCriticalSeverityEventType(mergedType, Boolean(mergedAction.alreadyAppliedOrderId))
        ? 'HIGH'
        : (mergedAction.actionSeverity ?? headline.suggestedAction.actionSeverity ?? null);
    const enforcedStockChange =
      hasSuggestedPortfolioMutation(mergedAction) || isDirectStockChangeEventType(mergedType)
        ? 'LIKELY'
        : (mergedAction.stockChangeLikelihood ??
          headline.suggestedAction.stockChangeLikelihood ??
          null);

    mergedAction = {
      ...mergedAction,
      importanceReason: headline.suggestedAction.importanceReason ?? mergedAction.importanceReason ?? null,
      actionSeverity: enforcedSeverity,
      stockChangeLikelihood: enforcedStockChange,
      suggestedComment: updatedComment,
    };

    groupedEvents.push({
      fingerprint: earliest.fingerprint,
      investmentId: earliest.investmentId,
      mergeTargetEventId: group.mergeTargetEventId,
      themeKey: group.themeKey,
      sourceFingerprints,
      hasNewUpdate,
      isStructured: isStructuredGroup,
      type: mergedType,
      title: headline.title.slice(0, 300),
      summary: headline.summary.slice(0, 2000),
      eventDate: latestEventDate,
      announcedAt: latestAnnouncedAt,
      sourceName: mergedSources,
      sourceUrl: latestSourceUrl,
      aiConfidence: structuredFirst?.aiConfidence ?? headline.aiConfidence,
      updates,
      suggestedAction: mergedAction,
    });
  }

  return { ignoredEvents, groupedEvents };
}
