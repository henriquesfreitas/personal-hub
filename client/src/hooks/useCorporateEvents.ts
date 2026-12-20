import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import {
  approveCorporateEvent,
  dismissCorporateEvent,
  fetchCorporateEventRuns,
  fetchCorporateEvents,
  reopenCorporateEvent,
  triggerCorporateEventCheck,
} from '../services/corporate-event-api-client';
import type {
  ApproveCorporateEventPayload,
  CorporateEventCheckRun,
  CorporateEventItem,
  CorporateEventsListResponse,
  CorporateEventStatus,
} from '../types/corporate-event';
import { ACTIVE_INVESTMENTS_QUERY_KEY } from './useInvestments';

export const CORPORATE_EVENTS_QUERY_KEY = ['corporate-events'] as const;
export const CORPORATE_EVENT_RUNS_QUERY_KEY = ['corporate-events', 'runs'] as const;

export function useCorporateEvents(
  params: {
    status?: 'ALL' | CorporateEventStatus;
    investmentId?: string;
    limit?: number;
  } = {},
  enabled = true,
): UseQueryResult<CorporateEventsListResponse> {
  return useQuery({
    queryKey: [...CORPORATE_EVENTS_QUERY_KEY, 'list', params] as const,
    queryFn: () => fetchCorporateEvents(params),
    enabled,
    staleTime: 30_000,
    refetchInterval: (query) => (query.state.data?.activeRun ? 3_000 : false),
  });
}

export function useCorporateEventRuns(
  enabled = true,
): UseQueryResult<{ runs: CorporateEventCheckRun[] }> {
  return useQuery({
    queryKey: CORPORATE_EVENT_RUNS_QUERY_KEY,
    queryFn: () => fetchCorporateEventRuns(10),
    enabled,
    staleTime: 10_000,
    refetchInterval: (query) => {
      const hasRunning = query.state.data?.runs.some((run) => run.status === 'RUNNING');
      return hasRunning ? 3_000 : false;
    },
  });
}

export function useTriggerCorporateEventCheck(): UseMutationResult<{
  run: { id: string; status: string; trigger: string; startedAt: string };
}> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => triggerCorporateEventCheck(),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: CORPORATE_EVENTS_QUERY_KEY });
    },
  });
}

export function useApproveCorporateEvent(): UseMutationResult<
  CorporateEventItem,
  Error,
  { id: string; payload: ApproveCorporateEventPayload }
> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, payload }) => approveCorporateEvent(id, payload),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ACTIVE_INVESTMENTS_QUERY_KEY });
      void qc.invalidateQueries({ queryKey: ['orders'] });
      void qc.invalidateQueries({ queryKey: ['comments'] });
      void qc.invalidateQueries({ queryKey: CORPORATE_EVENTS_QUERY_KEY });
    },
  });
}

export function useDismissCorporateEvent(): UseMutationResult<CorporateEventItem, Error, string> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => dismissCorporateEvent(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: CORPORATE_EVENTS_QUERY_KEY });
    },
  });
}

export function useReopenCorporateEvent(): UseMutationResult<CorporateEventItem, Error, string> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => reopenCorporateEvent(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: CORPORATE_EVENTS_QUERY_KEY });
    },
  });
}
