import type {
  ConcursoLocationScope,
  ConcursoStatus,
  ConcursoWorkMode,
  Prisma,
} from '../../generated/prisma/client.js';
import { isoDateToUtcMidnightOrNull } from '../../lib/date.js';
import { normalizeSearchText } from '../../lib/text.js';
import {
  areBancasAndDeadlinesCompatible,
  areLocationsCompatible,
  areSameConcursoDeterministically,
  buildDeterministicCanonicalKey,
  isHeadlineLikeText,
  mergeConcursoFingerprints,
  mergeConcursoSourceNames,
  mergeConcursoSources,
  normalizeConcursoCanonicalKey,
  type ConcursoMatchable,
} from './concurso-grouping.js';
import type {
  ConcursoCandidate,
  ConcursoSourceEntry,
  VerifiedConcursoDecision,
} from './types.js';

const CONFIDENCE_RANK: Readonly<Record<string, number>> = {
  HIGH: 4,
  MEDIUM: 3,
  LOW: 2,
  KEYWORD_ONLY: 1,
};

const STATUS_RANK: Readonly<Record<ConcursoStatus, number>> = { OPEN: 3, UPCOMING: 2, CLOSED: 1 };
const LOCATION_SCOPE_RANK: Readonly<Record<ConcursoLocationScope, number>> = {
  SANTA_CATARINA: 3,
  REMOTE: 2,
  NACIONAL: 1,
};
const WORK_MODE_RANK: Readonly<Record<ConcursoWorkMode, number>> = {
  REMOTE: 4,
  HYBRID: 3,
  IN_PERSON: 2,
  UNSPECIFIED: 1,
};

export interface MergeableConcursoRecord {
  id: string;
  fingerprint: string;
  canonicalKey: string | null;
  sourceFingerprints: string[];
  title: string;
  organization: string;
  banca: string | null;
  status: ConcursoStatus;
  locationScope: ConcursoLocationScope;
  city: string | null;
  state: string | null;
  workMode: ConcursoWorkMode;
  roles: string[];
  educationRequirement: string | null;
  acceptsSistemasInformacao: boolean;
  salaryText: string | null;
  vacanciesText: string | null;
  registrationStart: Date | null;
  registrationEnd: Date | null;
  sourceName: string;
  sourceUrl: string;
  sources: ConcursoSourceEntry[];
  editalUrl: string | null;
  aiSummary: string | null;
  aiConfidence: string | null;
  firstSeenAt: Date;
  lastSeenAt: Date;
  missedFullRunsCount: number;
  closedAt: Date | null;
  notifiedOpenAt: Date | null;
  notifiedUpcomingAt: Date | null;
  notificationAt: Date | null;
  notificationSeenAt: Date | null;
  isFavorite: boolean;
  isDismissed: boolean;
  notes: string | null;
}

export interface VerifiedCandidateItem {
  candidate: ConcursoCandidate;
  decision: VerifiedConcursoDecision;
}

function confidenceScore(confidence: string | null): number {
  return confidence ? (CONFIDENCE_RANK[confidence] ?? 0) : 0;
}

function pickCleanerOrganization(a: string, b: string): string {
  const aIsHeadline = isHeadlineLikeText(a);
  const bIsHeadline = isHeadlineLikeText(b);
  if (aIsHeadline && !bIsHeadline) return b;
  if (bIsHeadline && !aIsHeadline) return a;
  return b.length > a.length ? b : a;
}

function pickLaterDate(a: Date | null, b: Date | null): Date | null {
  if (a && b) return a.getTime() >= b.getTime() ? a : b;
  return a ?? b;
}

function pickEarlierDate(a: Date | null, b: Date | null): Date | null {
  if (a && b) return a.getTime() <= b.getTime() ? a : b;
  return a ?? b;
}

/** Merges role lists case/accent-insensitively, capped at 20 entries. */
export function mergeConcursoRoles(existing: readonly string[], incoming: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const role of [...existing, ...incoming]) {
    const clean = role.trim().slice(0, 120);
    if (!clean) continue;
    const key = normalizeSearchText(clean);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(clean);
    if (result.length >= 20) break;
  }
  return result;
}

/** Concatenates distinct user notes safely without losing either note. */
export function mergeConcursoNotes(a: string | null, b: string | null): string | null {
  const cleanA = a?.trim() ?? '';
  const cleanB = b?.trim() ?? '';
  if (!cleanA) return cleanB || null;
  if (!cleanB) return cleanA;
  if (cleanA === cleanB || cleanA.includes(cleanB)) return cleanA;
  if (cleanB.includes(cleanA)) return cleanB;
  return `${cleanA}\n---\n${cleanB}`.slice(0, 2000);
}

/** Groups items into connected components under a symmetric pairwise predicate. */
export function clusterByPredicate<T>(
  items: readonly T[],
  matches: (a: T, b: T) => boolean,
): T[][] {
  const parent = items.map((_, i) => i);
  const find = (i: number): number => {
    let root = i;
    for (;;) {
      const p = parent[root];
      if (p === undefined || p === root) break;
      root = p;
    }
    let cur = i;
    for (;;) {
      const next = parent[cur];
      if (next === undefined || next === root) break;
      parent[cur] = root;
      cur = next;
    }
    return root;
  };

  for (let i = 0; i < items.length; i += 1) {
    const left = items[i];
    if (left === undefined) continue;
    for (let j = i + 1; j < items.length; j += 1) {
      const right = items[j];
      if (right !== undefined && matches(left, right)) {
        const ri = find(i);
        const rj = find(j);
        if (ri !== rj) parent[rj] = ri;
      }
    }
  }

  const buckets = new Map<number, T[]>();
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (item === undefined) continue;
    const root = find(i);
    const bucket = buckets.get(root);
    if (bucket) bucket.push(item);
    else buckets.set(root, [item]);
  }
  return Array.from(buckets.values());
}

/** Picks a stable surviving record when consolidating multiple duplicate DB rows. */
export function pickSurvivorConcurso<T extends MergeableConcursoRecord>(group: readonly T[]): T {
  const first = group[0];
  if (!first) throw new Error('Cannot pick survivor from an empty concurso group');
  const sorted = [...group].sort((a, b) => {
    if (a.isFavorite !== b.isFavorite) return a.isFavorite ? -1 : 1;
    if (a.isDismissed !== b.isDismissed) return a.isDismissed ? 1 : -1;
    const statusDiff = STATUS_RANK[b.status] - STATUS_RANK[a.status];
    if (statusDiff !== 0) return statusDiff;
    const confDiff = confidenceScore(b.aiConfidence) - confidenceScore(a.aiConfidence);
    if (confDiff !== 0) return confDiff;
    const seenDiff = a.firstSeenAt.getTime() - b.firstSeenAt.getTime();
    if (seenDiff !== 0) return seenDiff;
    return a.id.localeCompare(b.id);
  });
  return sorted[0] ?? first;
}

function pickFirstNonEmpty(
  rows: readonly MergeableConcursoRecord[],
  getter: (row: MergeableConcursoRecord) => string | null,
): string | null {
  for (const row of rows) {
    const val = getter(row);
    if (val !== null && val.length > 0) return val;
  }
  return null;
}

function resolveMergedNotificationSeenAt(
  all: readonly MergeableConcursoRecord[],
  isDismissed: boolean,
  status: ConcursoStatus,
): Date | null {
  const withNotif = all.filter((row) => row.notificationAt !== null);
  const allSeen = withNotif.length > 0 && withNotif.every((row) => row.notificationSeenAt !== null);
  if (allSeen || isDismissed || status === 'CLOSED') {
    const pool = allSeen ? withNotif : all;
    return pool.reduce<Date | null>((acc, r) => pickLaterDate(acc, r.notificationSeenAt), null);
  }
  return null;
}

function mergeAllSources(rows: readonly MergeableConcursoRecord[]): ConcursoSourceEntry[] {
  return rows.reduce<ConcursoSourceEntry[]>((acc, row) => {
    const entries =
      row.sources.length > 0
        ? row.sources
        : [{ sourceName: row.sourceName, sourceUrl: row.sourceUrl, firstSeenAt: row.firstSeenAt.toISOString() }];
    return mergeConcursoSources(acc, entries);
  }, []);
}

/** Merges duplicate Concurso DB rows while preserving user fields and notification markers. */
export function mergeConcursoRecords(
  survivor: MergeableConcursoRecord,
  others: readonly MergeableConcursoRecord[],
): Omit<MergeableConcursoRecord, 'id' | 'fingerprint'> {
  const all = [survivor, ...others];
  const byQualityDesc = [...all].sort(
    (a, b) =>
      confidenceScore(b.aiConfidence) - confidenceScore(a.aiConfidence) ||
      STATUS_RANK[b.status] - STATUS_RANK[a.status] ||
      b.lastSeenAt.getTime() - a.lastSeenAt.getTime(),
  );
  const best = byQualityDesc[0] ?? survivor;
  const mergedSources = mergeAllSources(all);
  const status = all.reduce<ConcursoStatus>(
    (acc, r) => (STATUS_RANK[r.status] > STATUS_RANK[acc] ? r.status : acc),
    survivor.status,
  );
  const locationScope = all.reduce<ConcursoLocationScope>(
    (acc, r) => (LOCATION_SCOPE_RANK[r.locationScope] > LOCATION_SCOPE_RANK[acc] ? r.locationScope : acc),
    survivor.locationScope,
  );
  const workMode = all.reduce<ConcursoWorkMode>(
    (acc, r) => (WORK_MODE_RANK[r.workMode] > WORK_MODE_RANK[acc] ? r.workMode : acc),
    survivor.workMode,
  );
  const organization = all.reduce((acc, r) => pickCleanerOrganization(acc, r.organization), survivor.organization);
  const isDismissed = all.every((r) => r.isDismissed);
  const state = pickFirstNonEmpty(byQualityDesc, (r) => r.state);
  const explicitKey =
    all.map((r) => normalizeConcursoCanonicalKey(r.canonicalKey)).find((k) => k !== null) ?? null;

  return {
    canonicalKey:
      explicitKey ?? buildDeterministicCanonicalKey({ organization, title: best.title, state, locationScope }),
    sourceFingerprints: mergeConcursoFingerprints(...all.map((r) => [r.fingerprint, ...r.sourceFingerprints])),
    title: best.title.slice(0, 300),
    organization: organization.slice(0, 200),
    banca: pickFirstNonEmpty(byQualityDesc, (r) => r.banca),
    status,
    locationScope,
    city: pickFirstNonEmpty(byQualityDesc, (r) => r.city),
    state,
    workMode,
    roles: all.reduce<string[]>((acc, r) => mergeConcursoRoles(acc, r.roles), []),
    educationRequirement: pickFirstNonEmpty(byQualityDesc, (r) => r.educationRequirement),
    acceptsSistemasInformacao: all.some((r) => r.acceptsSistemasInformacao),
    salaryText: pickFirstNonEmpty(byQualityDesc, (r) => r.salaryText),
    vacanciesText: pickFirstNonEmpty(byQualityDesc, (r) => r.vacanciesText),
    registrationStart: all.reduce<Date | null>((acc, r) => pickEarlierDate(acc, r.registrationStart), null),
    registrationEnd: all.reduce<Date | null>((acc, r) => pickLaterDate(acc, r.registrationEnd), null),
    sourceName: mergeConcursoSourceNames(mergedSources, best.sourceName),
    sourceUrl: (
      best.sourceUrl.length > 0 ? best.sourceUrl : (mergedSources[0]?.sourceUrl ?? survivor.sourceUrl)
    ).slice(0, 1000),
    sources: mergedSources,
    editalUrl: pickFirstNonEmpty(byQualityDesc, (r) => r.editalUrl),
    aiSummary: pickFirstNonEmpty(byQualityDesc, (r) => r.aiSummary),
    aiConfidence: best.aiConfidence,
    firstSeenAt: all.reduce((acc, r) => (r.firstSeenAt.getTime() < acc.getTime() ? r.firstSeenAt : acc), survivor.firstSeenAt),
    lastSeenAt: all.reduce((acc, r) => (r.lastSeenAt.getTime() > acc.getTime() ? r.lastSeenAt : acc), survivor.lastSeenAt),
    missedFullRunsCount: Math.min(...all.map((r) => r.missedFullRunsCount)),
    closedAt: status === 'CLOSED' ? all.reduce<Date | null>((acc, r) => pickLaterDate(acc, r.closedAt), null) : null,
    notifiedOpenAt: all.reduce<Date | null>((acc, r) => pickEarlierDate(acc, r.notifiedOpenAt), null),
    notifiedUpcomingAt: all.reduce<Date | null>((acc, r) => pickEarlierDate(acc, r.notifiedUpcomingAt), null),
    notificationAt: all.reduce<Date | null>((acc, r) => pickLaterDate(acc, r.notificationAt), null),
    notificationSeenAt: resolveMergedNotificationSeenAt(all, isDismissed, status),
    isFavorite: all.some((r) => r.isFavorite),
    isDismissed,
    notes: all.reduce<string | null>((acc, r) => mergeConcursoNotes(acc, r.notes), null),
  };
}

function toVerifiedMatchable(item: VerifiedCandidateItem): ConcursoMatchable {
  return {
    fingerprint: item.candidate.fingerprint,
    sourceFingerprints: item.candidate.sourceFingerprints,
    canonicalKey: item.decision.canonicalKey,
    title: item.candidate.title,
    organization: item.candidate.organization,
    state: item.decision.state ?? item.candidate.state,
    city: item.decision.city ?? item.candidate.city,
    locationScope: item.decision.locationScope,
    banca: item.decision.banca ?? item.candidate.bancaHint,
    registrationStart: item.decision.registrationStart,
    registrationEnd: item.decision.registrationEnd ?? item.candidate.registrationEndHint,
    sourceUrl: item.candidate.sourceUrl,
    sources: item.candidate.sources,
  };
}

function pickLaterIso(a: string | null, b: string | null): string | null {
  return a && b ? (a >= b ? a : b) : (a ?? b);
}

function mergeVerifiedCluster(cluster: readonly VerifiedCandidateItem[]): VerifiedCandidateItem {
  const sorted = [...cluster].sort(
    (a, b) =>
      STATUS_RANK[b.decision.status] - STATUS_RANK[a.decision.status] ||
      confidenceScore(b.decision.confidence) - confidenceScore(a.decision.confidence),
  );
  const primary = sorted[0];
  if (!primary) throw new Error('Cannot merge empty verified cluster');

  let mergedSources: ConcursoSourceEntry[] = [...primary.candidate.sources];
  let mergedFingerprints = mergeConcursoFingerprints(
    primary.candidate.fingerprint,
    primary.candidate.sourceFingerprints,
  );
  const mergedSourceKeys = [...primary.candidate.sourceKeys];
  let mergedDecision: VerifiedConcursoDecision = { ...primary.decision };

  for (const item of sorted.slice(1)) {
    mergedSources = mergeConcursoSources(mergedSources, item.candidate.sources);
    mergedFingerprints = mergeConcursoFingerprints(
      mergedFingerprints,
      item.candidate.fingerprint,
      item.candidate.sourceFingerprints,
    );
    for (const key of item.candidate.sourceKeys) {
      if (!mergedSourceKeys.includes(key)) mergedSourceKeys.push(key);
    }
    mergedDecision = {
      ...mergedDecision,
      canonicalKey: mergedDecision.canonicalKey ?? item.decision.canonicalKey,
      mergeIntoConcursoId: mergedDecision.mergeIntoConcursoId ?? item.decision.mergeIntoConcursoId,
      banca: mergedDecision.banca ?? item.decision.banca,
      city: mergedDecision.city ?? item.decision.city,
      state: mergedDecision.state ?? item.decision.state,
      educationRequirement: mergedDecision.educationRequirement ?? item.decision.educationRequirement,
      salaryText: mergedDecision.salaryText ?? item.decision.salaryText,
      vacanciesText: mergedDecision.vacanciesText ?? item.decision.vacanciesText,
      registrationStart: mergedDecision.registrationStart ?? item.decision.registrationStart,
      registrationEnd: pickLaterIso(mergedDecision.registrationEnd, item.decision.registrationEnd),
      editalUrl: mergedDecision.editalUrl ?? item.decision.editalUrl,
      roles: mergeConcursoRoles(mergedDecision.roles, item.decision.roles),
    };
  }

  return {
    candidate: {
      ...primary.candidate,
      sourceFingerprints: mergedFingerprints,
      sourceKeys: mergedSourceKeys,
      sources: mergedSources,
      sourceName: mergeConcursoSourceNames(mergedSources, primary.candidate.sourceName),
    },
    decision: mergedDecision,
  };
}

/** Collapses multiple newly-verified candidates in the same run that represent the same exam. */
export function groupVerifiedCandidatesInBatch(
  entries: readonly VerifiedCandidateItem[],
): VerifiedCandidateItem[] {
  if (entries.length <= 1) return [...entries];
  const clusters = clusterByPredicate(entries, (a, b) => {
    const matchA = toVerifiedMatchable(a);
    const matchB = toVerifiedMatchable(b);
    const sharedMergeId =
      Boolean(a.decision.mergeIntoConcursoId) &&
      a.decision.mergeIntoConcursoId === b.decision.mergeIntoConcursoId &&
      areLocationsCompatible(matchA, matchB) &&
      areBancasAndDeadlinesCompatible(matchA, matchB);
    return sharedMergeId || areSameConcursoDeterministically(matchA, matchB);
  });
  return clusters.map((c) => (c.length === 1 && c[0] ? c[0] : mergeVerifiedCluster(c)));
}

/**
 * Builds merged DB update fields when syncing a verified candidate into an existing Concurso row.
 * Never downgrades an already-OPEN exam back to UPCOMING or overwrites higher-confidence metadata.
 */
export function buildMergedSyncUpdateData(
  existing: MergeableConcursoRecord,
  candidate: ConcursoCandidate,
  decision: VerifiedConcursoDecision,
  effectiveStatus: ConcursoStatus,
  now: Date,
): {
  updateData: Prisma.ConcursoUpdateInput;
  finalStatus: ConcursoStatus;
  finalSourceUrl: string;
  mergedSources: ConcursoSourceEntry[];
  mergedFingerprints: string[];
  mergedCanonicalKey: string | null;
  becameOpenFromUpcoming: boolean;
  transitionedToOpen: boolean;
} {
  const nowIso = now.toISOString();
  const mergedSources = mergeConcursoSources(
    existing.sources,
    candidate.sources.map((src) => ({ ...src, firstSeenAt: src.firstSeenAt ?? nowIso })),
  );
  const mergedFingerprints = mergeConcursoFingerprints(
    existing.fingerprint,
    existing.sourceFingerprints,
    candidate.fingerprint,
    candidate.sourceFingerprints,
  );
  const mergedCanonicalKey =
    normalizeConcursoCanonicalKey(decision.canonicalKey) ??
    existing.canonicalKey ??
    buildDeterministicCanonicalKey({
      organization: candidate.organization || existing.organization,
      title: candidate.title || existing.title,
      state: decision.state ?? existing.state,
      locationScope: decision.locationScope,
    });

  const isStaleUpcoming = existing.status === 'OPEN' && effectiveStatus === 'UPCOMING';
  const finalStatus: ConcursoStatus = isStaleUpcoming ? 'OPEN' : effectiveStatus;
  const preserveExistingPrimary =
    isStaleUpcoming || confidenceScore(decision.confidence) < confidenceScore(existing.aiConfidence);

  const becameOpenFromUpcoming =
    existing.status === 'UPCOMING' && finalStatus === 'OPEN' && !existing.isDismissed;
  const transitionedToOpen = becameOpenFromUpcoming && existing.notifiedOpenAt === null;
  const finalSourceUrl = (preserveExistingPrimary ? existing.sourceUrl : candidate.sourceUrl).slice(0, 1000);

  const updateData: Prisma.ConcursoUpdateInput = {
    canonicalKey: mergedCanonicalKey,
    sourceFingerprints: mergedFingerprints,
    title: (preserveExistingPrimary ? existing.title : candidate.title).slice(0, 300),
    organization: pickCleanerOrganization(existing.organization, candidate.organization || existing.organization).slice(0, 200),
    banca: preserveExistingPrimary ? (existing.banca ?? decision.banca) : (decision.banca ?? existing.banca),
    status: finalStatus,
    locationScope:
      LOCATION_SCOPE_RANK[decision.locationScope] > LOCATION_SCOPE_RANK[existing.locationScope]
        ? decision.locationScope
        : existing.locationScope,
    city: preserveExistingPrimary ? (existing.city ?? decision.city) : (decision.city ?? existing.city),
    state: preserveExistingPrimary ? (existing.state ?? decision.state) : (decision.state ?? existing.state),
    workMode:
      WORK_MODE_RANK[decision.workMode] > WORK_MODE_RANK[existing.workMode]
        ? decision.workMode
        : existing.workMode,
    roles: mergeConcursoRoles(existing.roles, decision.roles),
    educationRequirement: preserveExistingPrimary
      ? (existing.educationRequirement ?? decision.educationRequirement)
      : (decision.educationRequirement ?? existing.educationRequirement),
    acceptsSistemasInformacao: existing.acceptsSistemasInformacao || decision.acceptsSistemasInformacao,
    salaryText: preserveExistingPrimary
      ? (existing.salaryText ?? decision.salaryText)
      : (decision.salaryText ?? existing.salaryText),
    vacanciesText: preserveExistingPrimary
      ? (existing.vacanciesText ?? decision.vacanciesText)
      : (decision.vacanciesText ?? existing.vacanciesText),
    registrationStart: pickEarlierDate(isoDateToUtcMidnightOrNull(decision.registrationStart), existing.registrationStart),
    registrationEnd: pickLaterDate(isoDateToUtcMidnightOrNull(decision.registrationEnd), existing.registrationEnd),
    sourceName: mergeConcursoSourceNames(mergedSources, preserveExistingPrimary ? existing.sourceName : candidate.sourceName),
    sourceUrl: finalSourceUrl,
    sources: mergedSources as unknown as Prisma.InputJsonValue,
    editalUrl: preserveExistingPrimary
      ? (existing.editalUrl ?? decision.editalUrl)
      : (decision.editalUrl ?? existing.editalUrl),
    aiSummary: preserveExistingPrimary ? (existing.aiSummary ?? (decision.summary || null)) : (decision.summary || existing.aiSummary),
    aiConfidence: preserveExistingPrimary ? existing.aiConfidence : decision.confidence,
    lastSeenAt: now,
    missedFullRunsCount: 0,
    closedAt: finalStatus === 'CLOSED' ? (existing.closedAt ?? now) : null,
    ...(becameOpenFromUpcoming ? { notificationAt: now, notificationSeenAt: null } : {}),
  };

  return {
    updateData,
    finalStatus,
    finalSourceUrl,
    mergedSources,
    mergedFingerprints,
    mergedCanonicalKey,
    becameOpenFromUpcoming,
    transitionedToOpen,
  };
}
