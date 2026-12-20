import { useEffect, useRef } from 'react';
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
  fetchStreamingConfig,
  fetchStreamingRuns,
  fetchStreamingTitles,
  importWatchlistCsv,
  triggerStreamingSync,
  updateStreamingConfig,
  updateStreamingTitle,
} from '../services/streaming-api-client';
import type {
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

export const streamingKeys = {
  all: ['streaming'] as const,
  titles: (filters: ListStreamingTitlesFilters) => ['streaming', 'titles', filters] as const,
  infiniteTitles: (filters: Omit<ListStreamingTitlesFilters, 'page'>) =>
    ['streaming', 'titles-infinite', filters] as const,
  config: ['streaming', 'config'] as const,
  runs: ['streaming', 'runs'] as const,
};

export function useStreamingTitles(
  filters: ListStreamingTitlesFilters = {},
): UseQueryResult<StreamingTitlesResponse> {
  return useQuery<StreamingTitlesResponse>({
    queryKey: streamingKeys.titles(filters),
    queryFn: () => fetchStreamingTitles(filters),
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
    queryFn: ({ pageParam }) => fetchStreamingTitles({ ...filters, page: pageParam }),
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
  const queryClient = useQueryClient();
  const previousRunningIdRef = useRef<string | null>(null);

  const query = useQuery<StreamingRunsResponse>({
    queryKey: streamingKeys.runs,
    queryFn: fetchStreamingRuns,
    refetchInterval: (currentQuery) => {
      const hasRunning = currentQuery.state.data?.runs.some((run) => run.status === 'RUNNING');
      return hasRunning ? 3_000 : false;
    },
  });

  useEffect(() => {
    const runs = query.data?.runs ?? [];
    const running = runs.find((run) => run.status === 'RUNNING');

    if (running) {
      previousRunningIdRef.current = running.id;
      return;
    }

    if (previousRunningIdRef.current) {
      const completed = runs.find((run) => run.id === previousRunningIdRef.current);
      previousRunningIdRef.current = null;
      void queryClient.invalidateQueries({ queryKey: streamingKeys.all });
      if (completed && onRunCompleted) {
        onRunCompleted(completed.status);
      }
    }
  }, [query.data, queryClient, onRunCompleted]);

  return query;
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
      void queryClient.invalidateQueries({ queryKey: streamingKeys.runs });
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
    },
  });
}
