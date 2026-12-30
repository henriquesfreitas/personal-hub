import { useEffect, useRef } from 'react';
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
import {
  commentsKeys,
  corporateEventsKeys,
  investmentsKeys,
  notificationsKeys,
  ordersKeys,
} from './query-keys';
import { usePollingJobRuns } from './usePollingJobRuns';

const NOTIFICATIONS_INVALIDATE_KEYS = [notificationsKeys.summary] as const;

export { corporateEventsKeys };
export const CORPORATE_EVENTS_QUERY_KEY = corporateEventsKeys.all;
export const CORPORATE_EVENT_RUNS_QUERY_KEY = corporateEventsKeys.runs;

export function useCorporateEvents(
  params: {
    status?: 'ALL' | CorporateEventStatus;
    investmentId?: string;
    limit?: number;
  } = {},
  enabled = true,
): UseQueryResult<CorporateEventsListResponse> {
  const qc = useQueryClient();
  const previousActiveRunIdRef = useRef<string | null>(null);

  const query = useQuery({
    queryKey: corporateEventsKeys.list(params),
    queryFn: () => fetchCorporateEvents(params),
    enabled,
    staleTime: 30_000,
    refetchInterval: (currentQuery) => (currentQuery.state.data?.activeRun ? 3_000 : false),
  });

  useEffect(() => {
    const activeRunId = query.data?.activeRun?.id ?? null;
    if (activeRunId) {
      previousActiveRunIdRef.current = activeRunId;
      return;
    }
    if (previousActiveRunIdRef.current) {
      previousActiveRunIdRef.current = null;
      void qc.invalidateQueries({ queryKey: notificationsKeys.summary });
    }
  }, [query.data?.activeRun?.id, qc]);

  return query;
}

export function useCorporateEventRuns(
  enabled = true,
): UseQueryResult<{ runs: CorporateEventCheckRun[] }> {
  return usePollingJobRuns({
    queryKey: corporateEventsKeys.runs,
    queryFn: () => fetchCorporateEventRuns(10),
    invalidateKey: corporateEventsKeys.all,
    extraInvalidateKeys: NOTIFICATIONS_INVALIDATE_KEYS,
    enabled,
    staleTime: 10_000,
  });
}

export function useTriggerCorporateEventCheck(): UseMutationResult<{
  run: { id: string; status: string; trigger: string; startedAt: string };
}> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => triggerCorporateEventCheck(),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: corporateEventsKeys.all });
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
      void qc.invalidateQueries({ queryKey: investmentsKeys.active });
      void qc.invalidateQueries({ queryKey: ordersKeys.all });
      void qc.invalidateQueries({ queryKey: commentsKeys.all });
      void qc.invalidateQueries({ queryKey: corporateEventsKeys.all });
      void qc.invalidateQueries({ queryKey: notificationsKeys.summary });
    },
  });
}

export function useDismissCorporateEvent(): UseMutationResult<CorporateEventItem, Error, string> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => dismissCorporateEvent(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: corporateEventsKeys.all });
      void qc.invalidateQueries({ queryKey: notificationsKeys.summary });
    },
  });
}

export function useReopenCorporateEvent(): UseMutationResult<CorporateEventItem, Error, string> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => reopenCorporateEvent(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: corporateEventsKeys.all });
      void qc.invalidateQueries({ queryKey: notificationsKeys.summary });
    },
  });
}
