import type {
  StreamingMediaType,
  StreamingPlatform,
  StreamingSourceStatus,
  StreamingSyncStatus,
} from '../../generated/prisma/client.js';

export type StreamingSyncScope = 'ALL' | 'CATALOG' | 'WATCHLIST';

export interface NormalizedCatalogTitle {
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
  platform: StreamingPlatform;
  platformUrl: string | null;
}

export interface NormalizedWatchlistTitle {
  imdbId: string;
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
  imdbUrl: string;
  watchlistPosition: number | null;
  watchlistAddedAt: Date | null;
}

export interface StreamingSourceLogEntry {
  sourceKey: string;
  sourceName: string;
  status: StreamingSourceStatus;
  httpStatus: number | null;
  itemsFetched: number;
  itemsMatched: number;
  durationMs: number;
  warningMessage: string | null;
  errorMessage: string | null;
}

export interface CatalogSliceFetchResult {
  platform: StreamingPlatform;
  mediaType: StreamingMediaType;
  sourceLog: StreamingSourceLogEntry;
  items: NormalizedCatalogTitle[];
}

export interface WatchlistFetchResult {
  sourceLog: StreamingSourceLogEntry;
  items: NormalizedWatchlistTitle[];
  totalReportedCount: number | null;
}

export interface WatchlistAvailabilityLookupResult {
  imdbId: string;
  justwatchId: string | null;
  justwatchUrl: string | null;
  posterUrl: string | null;
  synopsis: string | null;
  imdbRating: number | null;
  imdbVotes: number | null;
  platforms: StreamingPlatform[];
  hboMaxUrl: string | null;
  globoplayUrl: string | null;
}

export interface StreamingSyncRunSummary {
  runId: string;
  status: StreamingSyncStatus;
  sourcesCheckedCount: number;
  sourcesSucceededCount: number;
  catalogTitlesFetchedCount: number;
  watchlistTitlesFetchedCount: number;
  newCatalogTitlesCount: number;
  newWatchlistMatchesCount: number;
  limitations: string[];
  errorMessage: string | null;
  telegramNotified: boolean;
  telegramError: string | null;
}

export interface WatchlistCsvImportResult {
  importedCount: number;
  removedFromWatchlistCount: number;
  matchedOnStreamingCount: number;
  hboMaxMatches: number;
  globoplayMatches: number;
  availabilityCheckedCount: number;
  availabilityLookupError: string | null;
  newlyAvailableCount: number;
  telegramNotified: boolean;
}
