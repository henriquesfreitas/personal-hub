import { useEffect, useRef } from 'react';
import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';

export interface PollingJobRunSummary {
  id: string;
  status: string;
}

export interface UsePollingJobRunsOptions<
  TData extends { runs: TRun[] },
  TRun extends PollingJobRunSummary,
> {
  queryKey: readonly unknown[];
  queryFn: () => Promise<TData>;
  /** Query prefix to invalidate as soon as a RUNNING job transitions out of RUNNING. */
  invalidateKey?: readonly unknown[];
  /** Additional query keys to invalidate when a RUNNING job completes. */
  extraInvalidateKeys?: readonly (readonly unknown[])[];
  enabled?: boolean;
  staleTime?: number;
  pollIntervalMs?: number;
  onRunCompleted?: ((status: string) => void) | undefined;
}

const DEFAULT_POLL_INTERVAL_MS = 3_000;

/**
 * Shared TanStack Query polling hook for background job run histories
 * (Concursos search, Streaming sync, Corporate Events monitor).
 * Automatically polls while any run is `RUNNING` and invalidates related queries
 * as soon as that run completes.
 */
export function usePollingJobRuns<
  TData extends { runs: TRun[] },
  TRun extends PollingJobRunSummary,
>({
  queryKey,
  queryFn,
  invalidateKey,
  extraInvalidateKeys,
  enabled = true,
  staleTime,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  onRunCompleted,
}: UsePollingJobRunsOptions<TData, TRun>): UseQueryResult<TData> {
  const queryClient = useQueryClient();
  const previousRunningIdRef = useRef<string | null>(null);

  const query = useQuery<TData>({
    queryKey,
    queryFn,
    enabled,
    ...(staleTime !== undefined ? { staleTime } : {}),
    refetchInterval: (currentQuery) => {
      const hasRunning = currentQuery.state.data?.runs.some((run) => run.status === 'RUNNING');
      return hasRunning ? pollIntervalMs : false;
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
      if (invalidateKey) {
        void queryClient.invalidateQueries({ queryKey: invalidateKey });
      }
      if (extraInvalidateKeys) {
        for (const extraKey of extraInvalidateKeys) {
          void queryClient.invalidateQueries({ queryKey: extraKey });
        }
      }
      if (completed && onRunCompleted) {
        onRunCompleted(completed.status);
      }
    }
  }, [query.data, queryClient, invalidateKey, extraInvalidateKeys, onRunCompleted]);

  return query;
}
