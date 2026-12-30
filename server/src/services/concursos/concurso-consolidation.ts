import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import {
  areConcursoCyclesCompatible,
  areLocationsCompatible,
  areSameConcursoDeterministically,
  collectMatchableUrls,
  resolveScopePrefix,
} from './concurso-grouping.js';
import {
  clusterByPredicate,
  mergeConcursoRecords,
  pickSurvivorConcurso,
  type MergeableConcursoRecord,
} from './concurso-record-merger.js';
import {
  consolidateLegacyConcursosWithGemini,
  type LegacyConcursoConsolidationResult,
  type VerifyCandidatesOptions,
} from './gemini-concurso-verifier.js';
import type { ExistingActiveConcursoContext } from './types.js';

export interface ConsolidateExistingResult {
  rows: MergeableConcursoRecord[];
  mergedGroupsCount: number;
  limitations: string[];
}

export interface ConsolidateExistingOptions {
  consolidateLegacyImpl?: (
    activeConcursos: readonly ExistingActiveConcursoContext[],
    options: VerifyCandidatesOptions,
  ) => Promise<LegacyConcursoConsolidationResult>;
  verifyOptions?: VerifyCandidatesOptions;
  fetchImpl?: typeof fetch;
}

export function toActiveConcursoContext(row: MergeableConcursoRecord): ExistingActiveConcursoContext {
  return {
    id: row.id,
    canonicalKey: row.canonicalKey,
    title: row.title,
    organization: row.organization,
    status: row.status,
    locationScope: row.locationScope,
    state: row.state,
    city: row.city,
    banca: row.banca,
    roles: row.roles,
    registrationEnd: row.registrationEnd ? row.registrationEnd.toISOString().slice(0, 10) : null,
    sourceUrls: Array.from(collectMatchableUrls(row)),
  };
}

async function persistMergedClusters(
  db: PrismaClient,
  clusters: readonly MergeableConcursoRecord[][],
): Promise<{ rows: MergeableConcursoRecord[]; mergedCount: number }> {
  const nextRows: MergeableConcursoRecord[] = [];
  let mergedCount = 0;

  for (const cluster of clusters) {
    const single = cluster[0];
    if (cluster.length === 1 && single) {
      nextRows.push(single);
      continue;
    }
    if (cluster.length === 0) continue;

    const survivor = pickSurvivorConcurso(cluster);
    const others = cluster.filter((row) => row.id !== survivor.id);
    const redundantIds = others.map((row) => row.id);
    const merged = mergeConcursoRecords(survivor, others);
    const updateData = {
      ...merged,
      sources: merged.sources as unknown as Prisma.InputJsonValue,
    };

    if (typeof db.$transaction === 'function') {
      await db.$transaction(async (tx) => {
        await tx.concurso.update({ where: { id: survivor.id }, data: updateData });
        await tx.concurso.deleteMany({ where: { id: { in: redundantIds } } });
      });
    } else {
      await db.concurso.update({ where: { id: survivor.id }, data: updateData });
      await db.concurso.deleteMany({ where: { id: { in: redundantIds } } });
    }

    mergedCount += 1;
    nextRows.push({ id: survivor.id, fingerprint: survivor.fingerprint, ...merged });
  }

  return { rows: nextRows, mergedCount };
}

function hasUnkeyedSameScopePair(rows: readonly MergeableConcursoRecord[]): boolean {
  const active = rows.filter((row) => row.status === 'OPEN' || row.status === 'UPCOMING');
  if (active.length < 2) return false;
  const byScope = new Map<string, MergeableConcursoRecord[]>();
  for (const row of active) {
    const scopeKey = resolveScopePrefix(row.state, row.locationScope);
    const bucket = byScope.get(scopeKey) ?? [];
    bucket.push(row);
    byScope.set(scopeKey, bucket);
  }
  return Array.from(byScope.values()).some(
    (bucket) => bucket.length >= 2 && bucket.some((row) => row.canonicalKey === null),
  );
}

/**
 * Consolidates pre-existing duplicate Concurso rows in PostgreSQL atomically
 * (Phase 1: deterministic clustering; Phase 2: optional Gemini canonicalKey pass).
 */
export async function consolidateExistingDuplicateConcursos(
  db: PrismaClient,
  initialRows: readonly MergeableConcursoRecord[],
  options: ConsolidateExistingOptions = {},
): Promise<ConsolidateExistingResult> {
  const canDelete = typeof (db.concurso as { deleteMany?: unknown }).deleteMany === 'function';
  if (initialRows.length < 2 || !canDelete) {
    return { rows: [...initialRows], mergedGroupsCount: 0, limitations: [] };
  }

  const limitations: string[] = [];
  let workingRows = [...initialRows];
  let mergedGroupsCount = 0;

  const phase1Clusters = clusterByPredicate(workingRows, areSameConcursoDeterministically);
  if (phase1Clusters.some((c) => c.length > 1)) {
    const res = await persistMergedClusters(db, phase1Clusters);
    workingRows = res.rows;
    mergedGroupsCount += res.mergedCount;
  }

  if (!hasUnkeyedSameScopePair(workingRows)) {
    return { rows: workingRows, mergedGroupsCount, limitations };
  }

  const activeContexts = workingRows
    .filter((row) => row.status === 'OPEN' || row.status === 'UPCOMING')
    .map(toActiveConcursoContext);
  const consolidateFn = options.consolidateLegacyImpl ?? consolidateLegacyConcursosWithGemini;
  const aiRes = await consolidateFn(activeContexts, {
    ...options.verifyOptions,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });
  limitations.push(...aiRes.limitations);

  if (aiRes.canonicalKeysById.size === 0) {
    return { rows: workingRows, mergedGroupsCount, limitations };
  }

  const assignedIds = new Set<string>();
  for (const row of workingRows) {
    const assigned = aiRes.canonicalKeysById.get(row.id);
    if (assigned && !row.canonicalKey) {
      row.canonicalKey = assigned;
      assignedIds.add(row.id);
    }
  }

  const phase2Clusters = clusterByPredicate(
    workingRows,
    (a, b) =>
      Boolean(a.canonicalKey) &&
      a.canonicalKey === b.canonicalKey &&
      areLocationsCompatible(a, b) &&
      areConcursoCyclesCompatible(a, b),
  );
  const mergedIds = new Set(
    phase2Clusters.filter((c) => c.length > 1).flatMap((c) => c.map((r) => r.id)),
  );
  if (mergedIds.size > 0) {
    const res = await persistMergedClusters(db, phase2Clusters);
    workingRows = res.rows;
    mergedGroupsCount += res.mergedCount;
  }

  for (const row of workingRows) {
    if (assignedIds.has(row.id) && !mergedIds.has(row.id) && row.canonicalKey) {
      await db.concurso.update({
        where: { id: row.id },
        data: { canonicalKey: row.canonicalKey },
      });
    }
  }

  return { rows: workingRows, mergedGroupsCount, limitations };
}
