import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type UseInfiniteQueryResult,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import {
  dismissWatchlistNotifications,
  fetchStreamingConfig,
  fetchStreamingRuns,
  fetchStreamingTitles,
  importWatchlistCsv,
  triggerStreamingSync,
  updateStreamingConfig,
  updateStreamingTitle,
} from '../services/streaming-api-client';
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
import { notificationsKeys, streamingKeys } from './query-keys';
import { usePollingJobRuns } from './usePollingJobRuns';

const NOTIFICATIONS_INVALIDATE_KEYS = [notificationsKeys.summary] as const;

export { streamingKeys };

export function useStreamingTitles(
  filters: ListStreamingTitlesFilters = {},
): UseQueryResult<StreamingTitlesResponse> {
  return useQuery<StreamingTitlesResponse>({
    queryKey: streamingKeys.titles(filters),
    queryFn: ({ signal }) => fetchStreamingTitles(filters, signal),
  });
}

export function useInfiniteStreamingTitles(
  filters: Omit<ListStreamingTitlesFilters, 'page'> = {},
): UseInfiniteQueryResult<InfiniteData<StreamingTitlesResponse, number>> {
  return useInfiniteQuery<
    StreamingTitlesResponse,
    Error,
    InfiniteData<StreamingTitlesResponse, number>,
    ReturnType<typeof streamingKeys.infiniteTitles>,
    number
  >({
    queryKey: streamingKeys.infiniteTitles(filters),
    initialPageParam: 1,
    queryFn: ({ pageParam, signal }) => fetchStreamingTitles({ ...filters, page: pageParam }, signal),
    getNextPageParam: (lastPage) =>
      lastPage.pagination.page < lastPage.pagination.totalPages
        ? lastPage.pagination.page + 1
        : undefined,
  });
}

export function useStreamingConfig(): UseQueryResult<StreamingConfig> {
  return useQuery<StreamingConfig>({
    queryKey: streamingKeys.config,
    queryFn: fetchStreamingConfig,
  });
}

/**
 * Fetches recent sync runs and polls every 3 seconds while any run is RUNNING.
 * Invalidates all streaming queries and fires onRunCompleted when a run finishes.
 */
export function useStreamingRuns(
  onRunCompleted?: (status: string) => void,
): UseQueryResult<StreamingRunsResponse> {
  return usePollingJobRuns({
    queryKey: streamingKeys.runs,
    queryFn: fetchStreamingRuns,
    invalidateKey: streamingKeys.all,
    extraInvalidateKeys: NOTIFICATIONS_INVALIDATE_KEYS,
    onRunCompleted,
  });
}

export function useUpdateStreamingTitle(): UseMutationResult<
  StreamingTitleItem,
  Error,
  { id: string; payload: UpdateStreamingTitlePayload }
> {
  const queryClient = useQueryClient();

  return useMutation<
    StreamingTitleItem,
    Error,
    { id: string; payload: UpdateStreamingTitlePayload }
  >({
    mutationFn: ({ id, payload }) => updateStreamingTitle(id, payload),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: streamingKeys.all });
      void queryClient.invalidateQueries({ queryKey: notificationsKeys.summary });
    },
  });
}

export function useUpdateStreamingConfig(): UseMutationResult<
  StreamingConfig,
  Error,
  UpdateStreamingConfigPayload
> {
  const queryClient = useQueryClient();

  return useMutation<StreamingConfig, Error, UpdateStreamingConfigPayload>({
    mutationFn: (payload) => updateStreamingConfig(payload),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: streamingKeys.all });
    },
  });
}

export function useTriggerStreamingSync(): UseMutationResult<
  TriggerStreamingSyncResponse,
  Error,
  StreamingSyncScope | undefined
> {
  const queryClient = useQueryClient();

  return useMutation<TriggerStreamingSyncResponse, Error, StreamingSyncScope | undefined>({
    mutationFn: (scope) => triggerStreamingSync(scope ?? 'ALL'),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: streamingKeys.all });
    },
  });
}

export function useImportWatchlistCsv(): UseMutationResult<
  WatchlistCsvImportResult,
  Error,
  { csvText: string; lookupAvailability?: boolean }
> {
  const queryClient = useQueryClient();

  return useMutation<
    WatchlistCsvImportResult,
    Error,
    { csvText: string; lookupAvailability?: boolean }
  >({
    mutationFn: ({ csvText, lookupAvailability }) =>
      importWatchlistCsv(csvText, lookupAvailability ?? true),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: streamingKeys.all });
      void queryClient.invalidateQueries({ queryKey: notificationsKeys.summary });
    },
  });
}

export function useDismissWatchlistNotifications(): UseMutationResult<
  DismissWatchlistNotificationsResponse,
  Error,
  string[] | undefined
> {
  const queryClient = useQueryClient();

  return useMutation<DismissWatchlistNotificationsResponse, Error, string[] | undefined>({
    mutationFn: (titleIds) => dismissWatchlistNotifications(titleIds),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: streamingKeys.all });
      void queryClient.invalidateQueries({ queryKey: notificationsKeys.summary });
    },
  });
}
