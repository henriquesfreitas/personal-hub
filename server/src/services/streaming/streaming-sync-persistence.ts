import type {
  Prisma,
  PrismaClient,
  StreamingMediaType,
  StreamingPlatform,
  StreamingTitle,
} from '../../generated/prisma/client.js';
import { toNumberOrNull } from '../../lib/text.js';
import { classifyStreamingMediaType } from './novela-classifier.js';
import type {
  CatalogSliceFetchResult,
  NormalizedCatalogTitle,
  NormalizedWatchlistTitle,
  WatchlistAvailabilityLookupResult,
} from './types.js';

export interface MergedCatalogEntry {
  imdbId: string | null;
  justwatchId: string;
  title: string;
  originalTitle: string | null;
  mediaType: StreamingMediaType;
  releaseYear: number | null;
  imdbRating: number | null;
  imdbVotes: number | null;
  runtimeMinutes: number | null;
  genres: string[];
  synopsis: string | null;
  posterUrl: string | null;
  imdbUrl: string | null;
  justwatchUrl: string | null;
  platforms: Set<StreamingPlatform>;
  hboMaxUrl: string | null;
  globoplayUrl: string | null;
}

export interface StreamingTitleIndex {
  byId: Map<string, StreamingTitle>;
  byImdbId: Map<string, StreamingTitle>;
  byJustWatchId: Map<string, StreamingTitle>;
}

export function buildStreamingTitleIndex(rows: readonly StreamingTitle[]): StreamingTitleIndex {
  const byId = new Map<string, StreamingTitle>();
  const byImdbId = new Map<string, StreamingTitle>();
  const byJustWatchId = new Map<string, StreamingTitle>();

  for (const row of rows) {
    byId.set(row.id, row);
    if (row.imdbId) byImdbId.set(row.imdbId, row);
    if (row.justwatchId) byJustWatchId.set(row.justwatchId, row);
  }

  return { byId, byImdbId, byJustWatchId };
}

export function registerStreamingTitle(index: StreamingTitleIndex, row: StreamingTitle): void {
  index.byId.set(row.id, row);
  if (row.imdbId) index.byImdbId.set(row.imdbId, row);
  if (row.justwatchId) index.byJustWatchId.set(row.justwatchId, row);
}

export function mergePlatforms(
  existing: readonly StreamingPlatform[],
  incoming: readonly StreamingPlatform[],
): StreamingPlatform[] {
  return Array.from(new Set([...existing, ...incoming]));
}

export function mergeCatalogEntries(
  items: readonly NormalizedCatalogTitle[],
): MergedCatalogEntry[] {
  const byImdbId = new Map<string, MergedCatalogEntry>();
  const byJustWatchId = new Map<string, MergedCatalogEntry>();
  const mergedList: MergedCatalogEntry[] = [];

  for (const item of items) {
    let target =
      (item.imdbId ? byImdbId.get(item.imdbId) : undefined) ??
      byJustWatchId.get(item.justwatchId);

    if (!target) {
      target = {
        imdbId: item.imdbId,
        justwatchId: item.justwatchId,
        title: item.title,
        originalTitle: item.originalTitle,
        mediaType: item.mediaType,
        releaseYear: item.releaseYear,
        imdbRating: item.imdbRating,
        imdbVotes: item.imdbVotes,
        runtimeMinutes: item.runtimeMinutes,
        genres: [...item.genres],
        synopsis: item.synopsis,
        posterUrl: item.posterUrl,
        imdbUrl: item.imdbUrl,
        justwatchUrl: item.justwatchUrl,
        platforms: new Set<StreamingPlatform>(),
        hboMaxUrl: null,
        globoplayUrl: null,
      };
      mergedList.push(target);
    } else {
      if (item.mediaType === 'NOVELA' && target.mediaType === 'SERIES') {
        target.mediaType = 'NOVELA';
      }
      if (!target.imdbId && item.imdbId) target.imdbId = item.imdbId;
      if (!target.originalTitle && item.originalTitle) target.originalTitle = item.originalTitle;
      if (!target.releaseYear && item.releaseYear) target.releaseYear = item.releaseYear;
      if (
        item.imdbRating !== null &&
        (target.imdbRating === null || item.imdbRating > target.imdbRating)
      ) {
        target.imdbRating = item.imdbRating;
      }
      if (
        item.imdbVotes !== null &&
        (target.imdbVotes === null || item.imdbVotes > target.imdbVotes)
      ) {
        target.imdbVotes = item.imdbVotes;
      }
      if (!target.runtimeMinutes && item.runtimeMinutes) target.runtimeMinutes = item.runtimeMinutes;
      if (target.genres.length === 0 && item.genres.length > 0) target.genres = [...item.genres];
      if (!target.synopsis && item.synopsis) target.synopsis = item.synopsis;
      if (!target.posterUrl && item.posterUrl) target.posterUrl = item.posterUrl;
      if (!target.imdbUrl && item.imdbUrl) target.imdbUrl = item.imdbUrl;
      if (!target.justwatchUrl && item.justwatchUrl) target.justwatchUrl = item.justwatchUrl;
    }

    target.platforms.add(item.platform);
    if (item.platform === 'HBO_MAX' && item.platformUrl && !target.hboMaxUrl) {
      target.hboMaxUrl = item.platformUrl;
    }
    if (item.platform === 'GLOBOPLAY' && item.platformUrl && !target.globoplayUrl) {
      target.globoplayUrl = item.platformUrl;
    }

    if (target.imdbId) byImdbId.set(target.imdbId, target);
    byJustWatchId.set(target.justwatchId, target);
  }

  return mergedList;
}

/**
 * Upserts fetched catalog slices into `streaming_titles` and performs partial-failure-safe
 * platform pruning (only pruning a platform when both its MOVIE and SERIES slices are OK).
 */
export async function upsertAndPruneCatalogTitles(
  db: PrismaClient,
  index: StreamingTitleIndex,
  sliceResults: readonly CatalogSliceFetchResult[],
  options: { minImdbRating: number; now: Date },
): Promise<{ newCatalogTitlesCount: number }> {
  const { minImdbRating, now } = options;
  const seenHboIds = new Set<string>();
  const seenGloboIds = new Set<string>();
  let newCatalogTitlesCount = 0;

  const mergedCatalog = mergeCatalogEntries(sliceResults.flatMap((s) => s.items));

  for (const entry of mergedCatalog) {
    const existing =
      (entry.imdbId ? index.byImdbId.get(entry.imdbId) : undefined) ??
      index.byJustWatchId.get(entry.justwatchId);

    if (!existing) {
      const created = await db.streamingTitle.create({
        data: {
          imdbId: entry.imdbId,
          justwatchId: entry.justwatchId,
          title: entry.title,
          originalTitle: entry.originalTitle,
          mediaType: entry.mediaType,
          releaseYear: entry.releaseYear,
          imdbRating: entry.imdbRating,
          imdbVotes: entry.imdbVotes,
          runtimeMinutes: entry.runtimeMinutes,
          genres: entry.genres,
          synopsis: entry.synopsis,
          posterUrl: entry.posterUrl,
          imdbUrl: entry.imdbUrl,
          justwatchUrl: entry.justwatchUrl,
          platforms: Array.from(entry.platforms),
          hboMaxUrl: entry.hboMaxUrl,
          globoplayUrl: entry.globoplayUrl,
          catalogFirstSeenAt: now,
          catalogLastSeenAt: now,
        },
      });
      registerStreamingTitle(index, created);
      if (entry.platforms.has('HBO_MAX')) seenHboIds.add(created.id);
      if (entry.platforms.has('GLOBOPLAY')) seenGloboIds.add(created.id);
      newCatalogTitlesCount += 1;
      continue;
    }

    const mergedPlatforms = mergePlatforms(existing.platforms, Array.from(entry.platforms));
    const resolvedMediaType = classifyStreamingMediaType({
      baseMediaType: entry.mediaType,
      title: entry.title,
      originalTitle: entry.originalTitle ?? existing.originalTitle,
      genres: entry.genres.length > 0 ? entry.genres : existing.genres,
      synopsis: entry.synopsis ?? existing.synopsis,
      platformUrl:
        entry.globoplayUrl ?? existing.globoplayUrl ?? entry.hboMaxUrl ?? existing.hboMaxUrl,
      justwatchUrl: entry.justwatchUrl ?? existing.justwatchUrl,
      platforms: mergedPlatforms,
    });
    const canSetImdbId =
      entry.imdbId !== null && !existing.imdbId && !index.byImdbId.has(entry.imdbId);
    const canSetJustWatchId = !existing.justwatchId && !index.byJustWatchId.has(entry.justwatchId);

    const updateData: Prisma.StreamingTitleUpdateInput = {
      title: entry.title,
      originalTitle: entry.originalTitle ?? existing.originalTitle,
      mediaType: resolvedMediaType,
      releaseYear: entry.releaseYear ?? existing.releaseYear,
      imdbRating: entry.imdbRating ?? existing.imdbRating,
      imdbVotes: entry.imdbVotes ?? existing.imdbVotes,
      runtimeMinutes: entry.runtimeMinutes ?? existing.runtimeMinutes,
      genres: entry.genres.length > 0 ? entry.genres : existing.genres,
      synopsis: entry.synopsis ?? existing.synopsis,
      posterUrl: entry.posterUrl ?? existing.posterUrl,
      imdbUrl: entry.imdbUrl ?? existing.imdbUrl,
      justwatchUrl: entry.justwatchUrl ?? existing.justwatchUrl,
      platforms: mergedPlatforms,
      hboMaxUrl: entry.hboMaxUrl ?? existing.hboMaxUrl,
      globoplayUrl: entry.globoplayUrl ?? existing.globoplayUrl,
      catalogFirstSeenAt: existing.catalogFirstSeenAt ?? now,
      catalogLastSeenAt: now,
    };

    if (canSetImdbId) updateData.imdbId = entry.imdbId;
    if (canSetJustWatchId) updateData.justwatchId = entry.justwatchId;
    if (!existing.catalogFirstSeenAt) newCatalogTitlesCount += 1;

    const updated = await db.streamingTitle.update({
      where: { id: existing.id },
      data: updateData,
    });
    registerStreamingTitle(index, updated);
    if (entry.platforms.has('HBO_MAX')) seenHboIds.add(updated.id);
    if (entry.platforms.has('GLOBOPLAY')) seenGloboIds.add(updated.id);
  }

  // Partial-failure-safe pruning: only remove a platform flag when BOTH movie & series slices succeeded cleanly.
  const isSliceOk = (platform: StreamingPlatform, mediaType: StreamingMediaType): boolean =>
    sliceResults.some(
      (slice) =>
        slice.platform === platform &&
        slice.mediaType === mediaType &&
        slice.sourceLog.status === 'OK',
    );

  const hboClean = isSliceOk('HBO_MAX', 'MOVIE') && isSliceOk('HBO_MAX', 'SERIES');
  const globoClean = isSliceOk('GLOBOPLAY', 'MOVIE') && isSliceOk('GLOBOPLAY', 'SERIES');

  for (const row of index.byId.values()) {
    const rating = toNumberOrNull(row.imdbRating);
    const qualifiesForCatalogPrune = rating !== null && rating >= minImdbRating;
    if (!qualifiesForCatalogPrune) continue;

    let nextPlatforms = [...row.platforms];
    let nextHboUrl = row.hboMaxUrl;
    let nextGloboUrl = row.globoplayUrl;
    let changed = false;

    if (hboClean && nextPlatforms.includes('HBO_MAX') && !seenHboIds.has(row.id)) {
      nextPlatforms = nextPlatforms.filter((p) => p !== 'HBO_MAX');
      nextHboUrl = null;
      changed = true;
    }
    if (globoClean && nextPlatforms.includes('GLOBOPLAY') && !seenGloboIds.has(row.id)) {
      nextPlatforms = nextPlatforms.filter((p) => p !== 'GLOBOPLAY');
      nextGloboUrl = null;
      changed = true;
    }

    if (changed) {
      const leftAllPlatforms = nextPlatforms.length === 0;
      const updated = await db.streamingTitle.update({
        where: { id: row.id },
        data: {
          platforms: nextPlatforms,
          hboMaxUrl: nextHboUrl,
          globoplayUrl: nextGloboUrl,
          // Reset availability notification markers when a title cleanly leaves all tracked platforms
          // so a future return to HBO Max or Globoplay triggers a fresh Telegram + in-app alert.
          ...(leftAllPlatforms
            ? {
                watchlistAvailableAt: null,
                watchlistAvailableNotifiedAt: null,
                watchlistAvailableSeenAt: null,
              }
            : {}),
        },
      });
      registerStreamingTitle(index, updated);
    }
  }

  return { newCatalogTitlesCount };
}

/**
 * Upserts IMDb watchlist entries into `streaming_titles`, preserving user state,
 * and optionally prunes `inWatchlist` from titles no longer present.
 */
export async function upsertWatchlistItems(
  db: PrismaClient,
  index: StreamingTitleIndex,
  items: readonly NormalizedWatchlistTitle[],
  options: { now: Date; includePosterUrl: boolean; pruneMissing: boolean },
): Promise<{ upsertedRows: StreamingTitle[]; removedCount: number }> {
  const { now, includePosterUrl, pruneMissing } = options;
  const seenRowIds = new Set<string>();
  const upsertedRows: StreamingTitle[] = [];

  for (const item of items) {
    const existing = index.byImdbId.get(item.imdbId);
    if (!existing) {
      const created = await db.streamingTitle.create({
        data: {
          imdbId: item.imdbId,
          title: item.title,
          originalTitle: item.originalTitle,
          mediaType: item.mediaType,
          releaseYear: item.releaseYear,
          imdbRating: item.imdbRating,
          imdbVotes: item.imdbVotes,
          runtimeMinutes: item.runtimeMinutes,
          genres: item.genres,
          synopsis: item.synopsis,
          ...(includePosterUrl ? { posterUrl: item.posterUrl } : {}),
          imdbUrl: item.imdbUrl,
          inWatchlist: true,
          watchlistPosition: item.watchlistPosition,
          watchlistAddedAt: item.watchlistAddedAt ?? now,
        },
      });
      registerStreamingTitle(index, created);
      seenRowIds.add(created.id);
      upsertedRows.push(created);
      continue;
    }

    const updated = await db.streamingTitle.update({
      where: { id: existing.id },
      data: {
        title: existing.title || item.title,
        originalTitle: existing.originalTitle ?? item.originalTitle,
        releaseYear: existing.releaseYear ?? item.releaseYear,
        imdbRating: item.imdbRating ?? existing.imdbRating,
        imdbVotes: item.imdbVotes ?? existing.imdbVotes,
        runtimeMinutes: existing.runtimeMinutes ?? item.runtimeMinutes,
        genres: existing.genres.length > 0 ? existing.genres : item.genres,
        synopsis: existing.synopsis ?? item.synopsis,
        ...(includePosterUrl ? { posterUrl: existing.posterUrl ?? item.posterUrl } : {}),
        imdbUrl: item.imdbUrl,
        inWatchlist: true,
        watchlistPosition: item.watchlistPosition,
        watchlistAddedAt: existing.watchlistAddedAt ?? item.watchlistAddedAt ?? now,
      },
    });
    registerStreamingTitle(index, updated);
    seenRowIds.add(updated.id);
    upsertedRows.push(updated);
  }

  let removedCount = 0;
  if (pruneMissing) {
    const idsToRemove = Array.from(index.byId.values())
      .filter((row) => row.inWatchlist && !seenRowIds.has(row.id))
      .map((row) => row.id);
    removedCount = idsToRemove.length;

    if (idsToRemove.length > 0) {
      await db.streamingTitle.updateMany({
        where: { id: { in: idsToRemove } },
        data: {
          inWatchlist: false,
          watchlistPosition: null,
          watchlistAddedAt: null,
        },
      });
      for (const id of idsToRemove) {
        const row = index.byId.get(id);
        if (row) {
          index.byId.set(id, {
            ...row,
            inWatchlist: false,
            watchlistPosition: null,
            watchlistAddedAt: null,
          });
        }
      }
    }
  }

  return { upsertedRows, removedCount };
}

/**
 * Persists JustWatch availability lookup matches onto existing title rows,
 * updating the in-memory index (and optional caller list) in place.
 */
export async function applyAvailabilityLookupMatches(
  db: PrismaClient,
  index: StreamingTitleIndex,
  matches: readonly WatchlistAvailabilityLookupResult[],
): Promise<Map<string, StreamingTitle>> {
  const updatedByImdbId = new Map<string, StreamingTitle>();

  for (const match of matches) {
    const row = index.byImdbId.get(match.imdbId);
    if (!row) continue;

    const canSetJw =
      match.justwatchId !== null && !row.justwatchId && !index.byJustWatchId.has(match.justwatchId);
    const nextPlatforms = mergePlatforms(row.platforms, match.platforms);
    const resolvedMediaType = classifyStreamingMediaType({
      baseMediaType: row.mediaType,
      title: row.title,
      originalTitle: row.originalTitle,
      genres: row.genres,
      synopsis: row.synopsis ?? match.synopsis,
      platformUrl: match.globoplayUrl ?? row.globoplayUrl ?? match.hboMaxUrl ?? row.hboMaxUrl,
      justwatchUrl: row.justwatchUrl ?? match.justwatchUrl,
      platforms: nextPlatforms,
    });

    const updated = await db.streamingTitle.update({
      where: { id: row.id },
      data: {
        ...(canSetJw ? { justwatchId: match.justwatchId } : {}),
        mediaType: resolvedMediaType,
        justwatchUrl: row.justwatchUrl ?? match.justwatchUrl,
        posterUrl: row.posterUrl ?? match.posterUrl,
        synopsis: row.synopsis ?? match.synopsis,
        imdbRating: match.imdbRating ?? row.imdbRating,
        imdbVotes: match.imdbVotes ?? row.imdbVotes,
        platforms: nextPlatforms,
        hboMaxUrl: match.hboMaxUrl ?? row.hboMaxUrl,
        globoplayUrl: match.globoplayUrl ?? row.globoplayUrl,
      },
    });
    registerStreamingTitle(index, updated);
    updatedByImdbId.set(match.imdbId, updated);
  }

  return updatedByImdbId;
}
