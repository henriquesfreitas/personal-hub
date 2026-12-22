import { request } from './api-client';
import type {
  ApproveCorporateEventPayload,
  CorporateEventCheckRun,
  CorporateEventItem,
  CorporateEventsListResponse,
  CorporateEventStatus,
} from '../types/corporate-event';

export function fetchCorporateEvents(
  params: {
    status?: 'ALL' | CorporateEventStatus;
    investmentId?: string;
    limit?: number;
  } = {},
): Promise<CorporateEventsListResponse> {
  const search = new URLSearchParams();
  if (params.status) search.set('status', params.status);
  if (params.investmentId) search.set('investmentId', params.investmentId);
  if (params.limit !== undefined) search.set('limit', String(params.limit));
  const query = search.toString();
  return request<CorporateEventsListResponse>(
    `/api/corporate-events${query ? `?${query}` : ''}`,
  );
}

export function triggerCorporateEventCheck(): Promise<{
  run: { id: string; status: string; trigger: string; startedAt: string };
}> {
  return request('/api/corporate-events/check', { method: 'POST' });
}

export function fetchCorporateEventRuns(limit = 10): Promise<{ runs: CorporateEventCheckRun[] }> {
  return request<{ runs: CorporateEventCheckRun[] }>(
    `/api/corporate-events/runs?limit=${encodeURIComponent(String(limit))}`,
  );
}

export function approveCorporateEvent(
  id: string,
  payload: ApproveCorporateEventPayload,
): Promise<CorporateEventItem> {
  return request<CorporateEventItem>(`/api/corporate-events/${encodeURIComponent(id)}/approve`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function dismissCorporateEvent(id: string): Promise<CorporateEventItem> {
  return request<CorporateEventItem>(`/api/corporate-events/${encodeURIComponent(id)}/dismiss`, {
    method: 'POST',
  });
}

export function reopenCorporateEvent(id: string): Promise<CorporateEventItem> {
  return request<CorporateEventItem>(`/api/corporate-events/${encodeURIComponent(id)}/reopen`, {
    method: 'POST',
  });
}
