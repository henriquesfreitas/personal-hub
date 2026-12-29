import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import {
  fetchConcursoRuns,
  fetchConcursos,
  triggerConcursoSearch,
  updateConcurso,
} from '../services/concurso-api-client';
import type {
  ConcursoItem,
  ConcursoRunsResponse,
  ConcursosListResponse,
  ListConcursosFilters,
  TriggerConcursoRunResponse,
  UpdateConcursoPayload,
} from '../types/concurso';
import { concursosKeys } from './query-keys';
import { usePollingJobRuns } from './usePollingJobRuns';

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
