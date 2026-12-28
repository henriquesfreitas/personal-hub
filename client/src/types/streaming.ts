export type StreamingPlatform = 'HBO_MAX' | 'GLOBOPLAY';
export type StreamingMediaType = 'MOVIE' | 'SERIES' | 'NOVELA';
export type StreamingSyncTrigger = 'SCHEDULED' | 'MANUAL_UI' | 'TELEGRAM';
export type StreamingSyncStatus = 'RUNNING' | 'SUCCESS' | 'PARTIAL' | 'FAILED';
export type StreamingSourceStatus = 'OK' | 'WARNING' | 'BLOCKED' | 'ERROR';
export type StreamingView = 'CATALOG' | 'WATCHLIST';
export type StreamingViewedFilter = 'UNVIEWED' | 'VIEWED' | 'ALL';
export type StreamingSortBy =
  | 'RATING_DESC'
  | 'VOTES_DESC'
  | 'YEAR_DESC'
  | 'TITLE_ASC'
  | 'WATCHLIST_POS';
export type StreamingSyncScope = 'ALL' | 'CATALOG' | 'WATCHLIST';

export interface StreamingTitleItem {
  id: string;
  imdbId: string | null;
  justwatchId: string | null;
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
  platforms: StreamingPlatform[];
  hboMaxUrl: string | null;
  globoplayUrl: string | null;
  inWatchlist: boolean;
  watchlistPosition: number | null;
  watchlistAddedAt: string | null;
  watchlistAvailableAt: string | null;
  watchlistAvailableNotifiedAt: string | null;
  watchlistAvailableSeenAt: string | null;
  isViewed: boolean;
  viewedAt: string | null;
  notes: string | null;
  catalogFirstSeenAt: string | null;
  catalogLastSeenAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StreamingConfig {
  id: string;
  imdbWatchlistUrl: string;
  watchlistAutoSyncEnabled: boolean;
  minImdbRating: number;
  lastWatchlistSyncAt: string | null;
  lastWatchlistSyncSource: string | null;
  lastWatchlistSyncStatus: StreamingSourceStatus | null;
  lastWatchlistSyncError: string | null;
  updatedAt: string;
}

export interface StreamingActiveRun {
  id: string;
  status: StreamingSyncStatus;
  trigger: StreamingSyncTrigger;
  startedAt: string;
}

export interface StreamingCounts {
  catalogTotal: number;
  catalogUnviewed: number;
  catalogViewed: number;
  hboMaxCount: number;
  globoplayCount: number;
  watchlistTotal: number;
  watchlistAvailable: number;
  watchlistUnviewed: number;
}

export interface StreamingPagination {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface StreamingTitlesResponse {
  items: StreamingTitleItem[];
  pagination: StreamingPagination;
  counts: StreamingCounts;
  availableGenres: string[];
  unreadWatchlistNotifications: StreamingTitleItem[];
  config: StreamingConfig;
  activeRun: StreamingActiveRun | null;
}

export interface DismissWatchlistNotificationsResponse {
  dismissedCount: number;
}

export interface ListStreamingTitlesFilters {
  view?: StreamingView;
  platform?: 'ALL' | StreamingPlatform;
  mediaType?: 'ALL' | StreamingMediaType;
  viewed?: StreamingViewedFilter;
  watchlistOnly?: boolean;
  availableOnly?: boolean;
  minRating?: number;
  minVotes?: number;
  genre?: string;
  search?: string;
  sortBy?: StreamingSortBy;
  page?: number;
  pageSize?: number;
}

export interface UpdateStreamingTitlePayload {
  isViewed?: boolean;
  notes?: string | null;
}

export interface UpdateStreamingConfigPayload {
  imdbWatchlistUrl?: string;
  watchlistAutoSyncEnabled?: boolean;
  minImdbRating?: number;
}

export interface TriggerStreamingSyncResponse {
  run: StreamingActiveRun;
}

export interface StreamingSyncSourceLog {
  id: string;
  runId: string;
  sourceKey: string;
  sourceName: string;
  status: StreamingSourceStatus;
  httpStatus: number | null;
  itemsFetched: number;
  itemsMatched: number;
  durationMs: number;
  warningMessage: string | null;
  errorMessage: string | null;
  createdAt: string;
}

export interface StreamingSyncRun {
  id: string;
  trigger: StreamingSyncTrigger;
  status: StreamingSyncStatus;
  startedAt: string;
  finishedAt: string | null;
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
  sourceLogs: StreamingSyncSourceLog[];
}

export interface StreamingRunsResponse {
  runs: StreamingSyncRun[];
}

export interface WatchlistCsvImportResult {
  importedCount: number;
  removedFromWatchlistCount: number;
  matchedOnStreamingCount: number;
  hboMaxMatches: number;
  globoplayMatches: number;
  availabilityCheckedCount: number;
  availabilityLookupError: string | null;
  newlyAvailableCount?: number;
  telegramNotified?: boolean;
}
