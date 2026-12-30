import type {
  ConcursoLocationScope,
  ConcursoStatus,
  ConcursoWorkMode,
  Prisma,
  PrismaClient,
} from '../../generated/prisma/client.js';
import { isoDateToUtcMidnightOrNull } from '../../lib/date.js';
import {
  areBancasAndDeadlinesCompatible,
  areConcursoCyclesCompatible,
  areLocationsCompatible,
  areSameConcursoDeterministically,
  buildDeterministicCanonicalKey,
  collectMatchableFingerprints,
  collectMatchableUrls,
  mergeConcursoFingerprints,
  mergeConcursoSourceNames,
  mergeConcursoSources,
  normalizeConcursoCanonicalKey,
  normalizeConcursoUrl,
  parseConcursoSources,
  type ConcursoMatchable,
} from './concurso-grouping.js';
import {
  buildMergedSyncUpdateData,
  groupVerifiedCandidatesInBatch,
  type MergeableConcursoRecord,
  type VerifiedCandidateItem,
} from './concurso-record-merger.js';
import { toActiveConcursoContext } from './concurso-consolidation.js';
import type { NotifiableConcurso } from './concurso-notification-service.js';
import type {
  ConcursoCandidate,
  ExistingActiveConcursoContext,
  VerifiedConcursoDecision,
} from './types.js';

export interface RawExistingConcursoRow {
  id: string;
  fingerprint: string;
  canonicalKey?: string | null;
  sourceFingerprints?: string[];
  title: string;
  organization: string;
  banca?: string | null;
  status: ConcursoStatus;
  locationScope: ConcursoLocationScope;
  city: string | null;
  state: string | null;
  workMode: ConcursoWorkMode;
  roles?: string[];
  educationRequirement?: string | null;
  acceptsSistemasInformacao?: boolean;
  salaryText: string | null;
  vacanciesText?: string | null;
  registrationStart?: Date | null;
  registrationEnd: Date | null;
  sourceName?: string;
  sourceUrl: string;
  sources?: unknown;
  editalUrl?: string | null;
  aiSummary: string | null;
  aiConfidence: string | null;
  firstSeenAt?: Date;
  lastSeenAt?: Date;
  missedFullRunsCount: number;
  closedAt?: Date | null;
  notifiedOpenAt: Date | null;
  notifiedUpcomingAt: Date | null;
  notificationAt?: Date | null;
  notificationSeenAt?: Date | null;
  isFavorite?: boolean;
  isDismissed?: boolean;
  notes?: string | null;
}

export function toMergeableConcursoRecord(
  row: RawExistingConcursoRow,
  fallbackNow: Date,
): MergeableConcursoRecord {
  const firstSeenAt = row.firstSeenAt ?? fallbackNow;
  const lastSeenAt = row.lastSeenAt ?? firstSeenAt;
  const sourceName = row.sourceName ?? '';
  const sources = parseConcursoSources(row.sources, {
    sourceName: sourceName || 'Portal',
    sourceUrl: row.sourceUrl,
    firstSeenAt: firstSeenAt.toISOString(),
  });

  return {
    id: row.id,
    fingerprint: row.fingerprint,
    canonicalKey: normalizeConcursoCanonicalKey(row.canonicalKey),
    sourceFingerprints: mergeConcursoFingerprints(row.fingerprint, row.sourceFingerprints),
    title: row.title,
    organization: row.organization,
    banca: row.banca ?? null,
    status: row.status,
    locationScope: row.locationScope,
    city: row.city,
    state: row.state,
    workMode: row.workMode,
    roles: row.roles ?? [],
    educationRequirement: row.educationRequirement ?? null,
    acceptsSistemasInformacao: row.acceptsSistemasInformacao ?? true,
    salaryText: row.salaryText,
    vacanciesText: row.vacanciesText ?? null,
    registrationStart: row.registrationStart ?? null,
    registrationEnd: row.registrationEnd,
    sourceName,
    sourceUrl: row.sourceUrl,
    sources,
    editalUrl: row.editalUrl ?? null,
    aiSummary: row.aiSummary,
    aiConfidence: row.aiConfidence,
    firstSeenAt,
    lastSeenAt,
    missedFullRunsCount: row.missedFullRunsCount,
    closedAt: row.closedAt ?? null,
    notifiedOpenAt: row.notifiedOpenAt,
    notifiedUpcomingAt: row.notifiedUpcomingAt,
    notificationAt: row.notificationAt ?? null,
    notificationSeenAt: row.notificationSeenAt ?? null,
    isFavorite: row.isFavorite ?? false,
    isDismissed: row.isDismissed ?? false,
    notes: row.notes ?? null,
  };
}

export interface ExistingConcursoIndex {
  rows: MergeableConcursoRecord[];
  byId: Map<string, MergeableConcursoRecord>;
  byFingerprint: Map<string, MergeableConcursoRecord>;
  byCanonicalUrl: Map<string, MergeableConcursoRecord>;
  byCanonicalKey: Map<string, MergeableConcursoRecord[]>;
  register: (row: MergeableConcursoRecord) => void;
  toActiveContexts: () => ExistingActiveConcursoContext[];
}

export function buildExistingConcursoIndex(
  rows: readonly MergeableConcursoRecord[],
): ExistingConcursoIndex {
  const rowList: MergeableConcursoRecord[] = [];
  const byId = new Map<string, MergeableConcursoRecord>();
  const byFingerprint = new Map<string, MergeableConcursoRecord>();
  const byCanonicalUrl = new Map<string, MergeableConcursoRecord>();
  const byCanonicalKey = new Map<string, MergeableConcursoRecord[]>();

  const register = (row: MergeableConcursoRecord): void => {
    const existingIdx = rowList.findIndex((item) => item.id === row.id);
    if (existingIdx >= 0) rowList[existingIdx] = row;
    else rowList.push(row);
    byId.set(row.id, row);

    for (const fp of collectMatchableFingerprints(row)) byFingerprint.set(fp, row);
    for (const url of collectMatchableUrls(row)) byCanonicalUrl.set(url, row);
    const key = normalizeConcursoCanonicalKey(row.canonicalKey);
    if (key) {
      const list = byCanonicalKey.get(key) ?? [];
      const idx = list.findIndex((item) => item.id === row.id);
      if (idx >= 0) list[idx] = row;
      else list.push(row);
      byCanonicalKey.set(key, list);
    }
  };

  for (const row of rows) register(row);

  return {
    rows: rowList,
    byId,
    byFingerprint,
    byCanonicalUrl,
    byCanonicalKey,
    register,
    toActiveContexts: () =>
      rowList
        .filter((row) => row.status === 'OPEN' || row.status === 'UPCOMING')
        .map(toActiveConcursoContext),
  };
}

/** Finds an existing DB Concurso matching an incoming candidate or verified decision. */
export function findMatchingExistingConcurso(
  query: ConcursoMatchable & { mergeIntoConcursoId?: string | null },
  index: ExistingConcursoIndex,
): MergeableConcursoRecord | undefined {
  for (const fp of collectMatchableFingerprints(query)) {
    const matched = index.byFingerprint.get(fp);
    if (matched) return matched;
  }

  for (const url of collectMatchableUrls(query)) {
    const matched = index.byCanonicalUrl.get(url);
    if (matched) return matched;
  }

  if (query.mergeIntoConcursoId) {
    const target = index.byId.get(query.mergeIntoConcursoId);
    if (
      target &&
      (target.status === 'OPEN' || target.status === 'UPCOMING') &&
      areLocationsCompatible(target, query) &&
      areBancasAndDeadlinesCompatible(target, query)
    ) {
      return target;
    }
  }

  const key = normalizeConcursoCanonicalKey(query.canonicalKey);
  if (key) {
    const matches = (index.byCanonicalKey.get(key) ?? []).filter(
      (row) => areLocationsCompatible(row, query) && areConcursoCyclesCompatible(row, query),
    );
    const active = matches.find((r) => r.status === 'OPEN' || r.status === 'UPCOMING');
    if (active ?? matches[0]) return active ?? matches[0];
  }

  const activeHeuristic = index.rows.find(
    (row) =>
      (row.status === 'OPEN' || row.status === 'UPCOMING') &&
      areSameConcursoDeterministically(row, query),
  );
  return (
    activeHeuristic ??
    index.rows.find((row) => row.status === 'CLOSED' && areSameConcursoDeterministically(row, query))
  );
}

/**
 * Matches scraped candidates against existing DB rows: refreshes already-verified OPEN
 * rows (absorbing any new sources/fingerprints) and returns remaining candidates for AI.
 */
export async function matchCandidatesAgainstExisting(
  db: PrismaClient,
  candidates: readonly ConcursoCandidate[],
  existingIndex: ExistingConcursoIndex,
  now: Date,
  todayUtcStart: Date,
): Promise<{
  candidatesToVerify: ConcursoCandidate[];
  seenExistingIds: Set<string>;
  pendingNotificationConcursos: NotifiableConcurso[];
  pendingNotificationIds: Set<string>;
}> {
  const candidatesToVerify: ConcursoCandidate[] = [];
  const seenExistingIds = new Set<string>();
  const seenAlreadyVerifiedOpenIds: string[] = [];
  const pendingNotificationConcursos: NotifiableConcurso[] = [];
  const pendingNotificationIds = new Set<string>();

  for (const candidate of candidates) {
    const existing = findMatchingExistingConcurso(
      {
        fingerprint: candidate.fingerprint,
        sourceFingerprints: candidate.sourceFingerprints,
        title: candidate.title,
        organization: candidate.organization,
        state: candidate.state,
        city: candidate.city,
        banca: candidate.bancaHint,
        registrationEnd: candidate.registrationEndHint,
        firstSeenAt: now,
        sourceUrl: candidate.sourceUrl,
        sources: candidate.sources,
      },
      existingIndex,
    );

    const alreadyVerifiedOpen =
      existing !== undefined &&
      existing.status === 'OPEN' &&
      existing.aiConfidence !== null &&
      existing.aiConfidence !== 'KEYWORD_ONLY';

    if (!alreadyVerifiedOpen) {
      candidatesToVerify.push(candidate);
      continue;
    }

    seenExistingIds.add(existing.id);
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
    const mergedSourceName = mergeConcursoSourceNames(mergedSources, existing.sourceName);
    const metadataChanged =
      mergedSources.length !== existing.sources.length ||
      mergedFingerprints.length !== existing.sourceFingerprints.length ||
      (mergedSourceName.length > 0 && mergedSourceName !== existing.sourceName);

    if (metadataChanged) {
      await db.concurso.update({
        where: { id: existing.id },
        data: {
          sourceFingerprints: mergedFingerprints,
          sources: mergedSources as unknown as Prisma.InputJsonValue,
          ...(mergedSourceName ? { sourceName: mergedSourceName } : {}),
          lastSeenAt: now,
          missedFullRunsCount: 0,
        },
      });
      existing.sourceFingerprints = mergedFingerprints;
      existing.sources = mergedSources;
      if (mergedSourceName) existing.sourceName = mergedSourceName;
      existing.lastSeenAt = now;
      existing.missedFullRunsCount = 0;
      existingIndex.register(existing);
    } else {
      seenAlreadyVerifiedOpenIds.push(existing.id);
    }

    const notExpired =
      existing.registrationEnd === null || existing.registrationEnd >= todayUtcStart;
    if (
      existing.notifiedOpenAt === null &&
      !existing.isDismissed &&
      notExpired &&
      !pendingNotificationIds.has(existing.id)
    ) {
      pendingNotificationIds.add(existing.id);
      pendingNotificationConcursos.push(existing);
    }
  }

  if (seenAlreadyVerifiedOpenIds.length > 0) {
    await db.concurso.updateMany({
      where: { id: { in: seenAlreadyVerifiedOpenIds } },
      data: { lastSeenAt: now, missedFullRunsCount: 0 },
    });
  }

  return {
    candidatesToVerify,
    seenExistingIds,
    pendingNotificationConcursos,
    pendingNotificationIds,
  };
}

/** Persists grouped AI-verified candidates (creating new rows or merging into existing matches). */
export async function persistVerifiedConcursoBatch(
  db: PrismaClient,
  candidatesToVerify: readonly ConcursoCandidate[],
  decisions: ReadonlyMap<string, VerifiedConcursoDecision>,
  existingIndex: ExistingConcursoIndex,
  options: {
    todayIso: string;
    now: Date;
    seenExistingIds: Set<string>;
    pendingNotificationConcursos: NotifiableConcurso[];
    pendingNotificationIds: Set<string>;
  },
): Promise<{ newConcursos: NotifiableConcurso[]; openedFromUpcoming: NotifiableConcurso[] }> {
  const matchedEntries: VerifiedCandidateItem[] = [];
  for (const candidate of candidatesToVerify) {
    const decision = decisions.get(candidate.fingerprint);
    if (decision?.matches) matchedEntries.push({ candidate, decision });
  }
  const groupedEntries = groupVerifiedCandidatesInBatch(matchedEntries);
  const newConcursos: NotifiableConcurso[] = [];
  const openedFromUpcoming: NotifiableConcurso[] = [];
  const { todayIso, now, seenExistingIds, pendingNotificationConcursos, pendingNotificationIds } =
    options;

  for (const { candidate, decision } of groupedEntries) {
    const effectiveStatus: ConcursoStatus =
      decision.status === 'OPEN' && decision.registrationEnd && decision.registrationEnd < todayIso
        ? 'CLOSED'
        : decision.status;
    const resolvedCanonicalKey =
      normalizeConcursoCanonicalKey(decision.canonicalKey) ??
      buildDeterministicCanonicalKey({
        organization: candidate.organization,
        title: candidate.title,
        state: decision.state ?? candidate.state,
        locationScope: decision.locationScope,
      });

    const existing = findMatchingExistingConcurso(
      {
        fingerprint: candidate.fingerprint,
        sourceFingerprints: candidate.sourceFingerprints,
        canonicalKey: resolvedCanonicalKey,
        mergeIntoConcursoId: decision.mergeIntoConcursoId,
        title: candidate.title,
        organization: candidate.organization,
        state: decision.state ?? candidate.state,
        city: decision.city ?? candidate.city,
        locationScope: decision.locationScope,
        banca: decision.banca ?? candidate.bancaHint,
        registrationStart: decision.registrationStart,
        registrationEnd: decision.registrationEnd ?? candidate.registrationEndHint,
        firstSeenAt: now,
        sourceUrl: candidate.sourceUrl,
        sources: candidate.sources,
      },
      existingIndex,
    );

    if (!existing) {
      const nowIso = now.toISOString();
      const initialSources = mergeConcursoSources(
        [],
        candidate.sources.map((src) => ({ ...src, firstSeenAt: src.firstSeenAt ?? nowIso })),
      );
      const initialFingerprints = mergeConcursoFingerprints(
        candidate.fingerprint,
        candidate.sourceFingerprints,
      );
      const created = await db.concurso.create({
        data: {
          fingerprint: candidate.fingerprint,
          canonicalKey: resolvedCanonicalKey,
          sourceFingerprints: initialFingerprints,
          title: candidate.title.slice(0, 300),
          organization: candidate.organization.slice(0, 200),
          banca: decision.banca,
          status: effectiveStatus,
          locationScope: decision.locationScope,
          city: decision.city,
          state: decision.state,
          workMode: decision.workMode,
          roles: decision.roles,
          educationRequirement: decision.educationRequirement,
          acceptsSistemasInformacao: decision.acceptsSistemasInformacao,
          salaryText: decision.salaryText,
          vacanciesText: decision.vacanciesText,
          registrationStart: isoDateToUtcMidnightOrNull(decision.registrationStart),
          registrationEnd: isoDateToUtcMidnightOrNull(decision.registrationEnd),
          sourceName: mergeConcursoSourceNames(initialSources, candidate.sourceName),
          sourceUrl: candidate.sourceUrl.slice(0, 1000),
          sources: initialSources as unknown as Prisma.InputJsonValue,
          editalUrl: decision.editalUrl,
          aiSummary: decision.summary || null,
          aiConfidence: decision.confidence,
          firstSeenAt: now,
          lastSeenAt: now,
          missedFullRunsCount: 0,
          closedAt: effectiveStatus === 'CLOSED' ? now : null,
          ...(effectiveStatus === 'OPEN' || effectiveStatus === 'UPCOMING'
            ? { notificationAt: now, notificationSeenAt: null }
            : {}),
        },
      });
      seenExistingIds.add(created.id);
      existingIndex.register(
        toMergeableConcursoRecord(
          {
            ...(created as unknown as RawExistingConcursoRow),
            canonicalKey: resolvedCanonicalKey,
            sourceFingerprints: initialFingerprints,
            sources: initialSources,
          },
          now,
        ),
      );
      if (created.status === 'OPEN' || created.status === 'UPCOMING') {
        pendingNotificationIds.add(created.id);
        newConcursos.push(created);
      }
      continue;
    }

    const {
      updateData,
      finalStatus,
      finalSourceUrl,
      mergedSources,
      mergedFingerprints,
      mergedCanonicalKey,
      transitionedToOpen,
    } = buildMergedSyncUpdateData(existing, candidate, decision, effectiveStatus, now);
    const updated = await db.concurso.update({ where: { id: existing.id }, data: updateData });
    seenExistingIds.add(existing.id);
    existing.canonicalKey = mergedCanonicalKey;
    existing.sourceFingerprints = mergedFingerprints;
    existing.sources = mergedSources;
    existing.status = finalStatus;
    existing.sourceUrl = finalSourceUrl;
    existing.lastSeenAt = now;
    existing.missedFullRunsCount = 0;
    existingIndex.register(existing);

    if (transitionedToOpen) {
      pendingNotificationIds.add(existing.id);
      openedFromUpcoming.push(updated);
    } else if (!existing.isDismissed && !pendingNotificationIds.has(existing.id)) {
      const needsOpenNotif = finalStatus === 'OPEN' && existing.notifiedOpenAt === null;
      const needsUpcomingNotif =
        finalStatus === 'UPCOMING' &&
        existing.notifiedUpcomingAt === null &&
        existing.notifiedOpenAt === null;
      if (needsOpenNotif || needsUpcomingNotif) {
        pendingNotificationIds.add(existing.id);
        pendingNotificationConcursos.push(updated);
      }
    }
  }

  return { newConcursos, openedFromUpcoming };
}

/** Checks if a persisted Concurso row was observed during the current run via any alias. */
export function wasConcursoSeenInRun(
  row: {
    id: string;
    fingerprint: string;
    sourceFingerprints?: readonly string[];
    sourceUrl?: string | null;
    sources?: unknown;
  },
  seenExistingIds: ReadonlySet<string>,
  seenFingerprints: ReadonlySet<string>,
  seenCanonicalUrls: ReadonlySet<string>,
): boolean {
  if (seenExistingIds.has(row.id)) return true;
  for (const fp of mergeConcursoFingerprints(row.fingerprint, row.sourceFingerprints)) {
    if (seenFingerprints.has(fp)) return true;
  }
  const primaryNorm = normalizeConcursoUrl(row.sourceUrl);
  if (primaryNorm && seenCanonicalUrls.has(primaryNorm)) return true;
  for (const src of parseConcursoSources(row.sources)) {
    const norm = normalizeConcursoUrl(src.sourceUrl);
    if (norm && seenCanonicalUrls.has(norm)) return true;
  }
  return false;
}
