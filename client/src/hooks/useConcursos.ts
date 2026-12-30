import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import {
  dismissConcursoNotifications,
  fetchConcursoRuns,
  fetchConcursos,
  triggerConcursoSearch,
  updateConcurso,
} from '../services/concurso-api-client';
import type {
  ConcursoItem,
  ConcursoRunsResponse,
  ConcursosListResponse,
  DismissConcursoNotificationsResponse,
  ListConcursosFilters,
  TriggerConcursoRunResponse,
  UpdateConcursoPayload,
} from '../types/concurso';
import { concursosKeys, notificationsKeys } from './query-keys';
import { usePollingJobRuns } from './usePollingJobRuns';

const NOTIFICATIONS_INVALIDATE_KEYS = [notificationsKeys.summary] as const;

export { concursosKeys };

export function useConcursos(
  filters: ListConcursosFilters = {},
): UseQueryResult<ConcursosListResponse> {
  return useQuery<ConcursosListResponse>({
    queryKey: concursosKeys.list(filters),
    queryFn: ({ signal }) => fetchConcursos(filters, signal),
  });
}

/**
 * Fetches recent search runs and automatically polls every 3s while any run is
 * RUNNING, then refreshes the concursos list as soon as the run completes.
 */
export function useConcursoRuns(
  onRunCompleted?: (status: string) => void,
): UseQueryResult<ConcursoRunsResponse> {
  return usePollingJobRuns({
    queryKey: concursosKeys.runs,
    queryFn: fetchConcursoRuns,
    invalidateKey: concursosKeys.all,
    extraInvalidateKeys: NOTIFICATIONS_INVALIDATE_KEYS,
    onRunCompleted,
  });
}

export function useUpdateConcurso(): UseMutationResult<
  ConcursoItem,
  Error,
  { id: string; payload: UpdateConcursoPayload }
> {
  const queryClient = useQueryClient();

  return useMutation<ConcursoItem, Error, { id: string; payload: UpdateConcursoPayload }>({
    mutationFn: ({ id, payload }) => updateConcurso(id, payload),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: concursosKeys.all });
      void queryClient.invalidateQueries({ queryKey: notificationsKeys.summary });
    },
  });
}

export function useDismissConcursoNotifications(): UseMutationResult<
  DismissConcursoNotificationsResponse,
  Error,
  string[] | undefined
> {
  const queryClient = useQueryClient();

  return useMutation<DismissConcursoNotificationsResponse, Error, string[] | undefined>({
    mutationFn: (ids) => dismissConcursoNotifications(ids),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: concursosKeys.all });
      void queryClient.invalidateQueries({ queryKey: notificationsKeys.summary });
    },
  });
}

export function useTriggerConcursoSearch(): UseMutationResult<
  TriggerConcursoRunResponse,
  Error,
  undefined
> {
  const queryClient = useQueryClient();

  return useMutation<TriggerConcursoRunResponse, Error, undefined>({
    mutationFn: () => triggerConcursoSearch(),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: concursosKeys.all });
    },
  });
}
