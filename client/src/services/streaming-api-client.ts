import { request } from './api-client';
import type {
  DismissWatchlistNotificationsResponse,
  ListStreamingTitlesFilters,
  StreamingConfig,
  StreamingRunsResponse,
  StreamingSyncScope,
  StreamingTitleItem,
  StreamingTitlesResponse,
  TriggerStreamingSyncResponse,
  UpdateStreamingConfigPayload,
  UpdateStreamingTitlePayload,
  WatchlistCsvImportResult,
} from '../types/streaming';

export function fetchStreamingTitles(
  filters: ListStreamingTitlesFilters = {},
  signal?: AbortSignal,
): Promise<StreamingTitlesResponse> {
  const params = new URLSearchParams();
  if (filters.view) params.set('view', filters.view);
  if (filters.platform) params.set('platform', filters.platform);
  if (filters.mediaType) params.set('mediaType', filters.mediaType);
  if (filters.viewed) params.set('viewed', filters.viewed);
  if (filters.watchlistOnly) params.set('watchlistOnly', 'true');
  if (filters.availableOnly) params.set('availableOnly', 'true');
  if (filters.minRating !== undefined) params.set('minRating', String(filters.minRating));
  if (filters.minVotes !== undefined) params.set('minVotes', String(filters.minVotes));
  if (filters.genre && filters.genre !== 'ALL') params.set('genre', filters.genre);
  if (filters.search?.trim()) params.set('search', filters.search.trim());
  if (filters.sortBy) params.set('sortBy', filters.sortBy);
  if (filters.page !== undefined) params.set('page', String(filters.page));
  if (filters.pageSize !== undefined) params.set('pageSize', String(filters.pageSize));

  const qs = params.toString();
  return request<StreamingTitlesResponse>(
    `/api/streaming/titles${qs ? `?${qs}` : ''}`,
    signal ? { signal } : {},
  );
}

export function updateStreamingTitle(
  id: string,
  payload: UpdateStreamingTitlePayload,
): Promise<StreamingTitleItem> {
  return request<StreamingTitleItem>(`/api/streaming/titles/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export function fetchStreamingConfig(): Promise<StreamingConfig> {
  return request<StreamingConfig>('/api/streaming/config');
}

export function updateStreamingConfig(
  payload: UpdateStreamingConfigPayload,
): Promise<StreamingConfig> {
  return request<StreamingConfig>('/api/streaming/config', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export function triggerStreamingSync(
  scope: StreamingSyncScope = 'ALL',
): Promise<TriggerStreamingSyncResponse> {
  return request<TriggerStreamingSyncResponse>('/api/streaming/sync', {
    method: 'POST',
    body: JSON.stringify({ scope }),
  });
}

export function fetchStreamingRuns(): Promise<StreamingRunsResponse> {
  return request<StreamingRunsResponse>('/api/streaming/runs');
}

export function importWatchlistCsv(
  csvText: string,
  lookupAvailability = true,
): Promise<WatchlistCsvImportResult> {
  return request<WatchlistCsvImportResult>('/api/streaming/watchlist/import-csv', {
    method: 'POST',
    body: JSON.stringify({ csvText, lookupAvailability }),
  });
}

export function dismissWatchlistNotifications(
  titleIds?: string[],
): Promise<DismissWatchlistNotificationsResponse> {
  return request<DismissWatchlistNotificationsResponse>('/api/streaming/notifications/dismiss', {
    method: 'POST',
    body: JSON.stringify(titleIds && titleIds.length > 0 ? { titleIds } : {}),
  });
}
