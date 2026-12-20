import type {
  ApproveCorporateEventPayload,
  CorporateEventCheckRun,
  CorporateEventItem,
  CorporateEventsListResponse,
  CorporateEventStatus,
} from '../types/corporate-event';

const BASE_URL = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? 'http://localhost:3000';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (!headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(`${BASE_URL}${path}`, {
    ...init,
    credentials: 'include',
    headers,
  });

  if (!res.ok) {
    const body = (await res.json().catch(() => ({ error: res.statusText }))) as {
      error?: string;
    };
    throw new Error(body.error ?? `HTTP ${String(res.status)}`);
  }

  return res.json() as Promise<T>;
}

export function fetchCorporateEvents(params: {
  status?: 'ALL' | CorporateEventStatus;
  investmentId?: string;
  limit?: number;
} = {}): Promise<CorporateEventsListResponse> {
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
    `/api/corporate-events/runs?limit=${String(limit)}`,
  );
}

export function approveCorporateEvent(
  id: string,
  payload: ApproveCorporateEventPayload,
): Promise<CorporateEventItem> {
  return request<CorporateEventItem>(`/api/corporate-events/${id}/approve`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function dismissCorporateEvent(id: string): Promise<CorporateEventItem> {
  return request<CorporateEventItem>(`/api/corporate-events/${id}/dismiss`, {
    method: 'POST',
  });
}

export function reopenCorporateEvent(id: string): Promise<CorporateEventItem> {
  return request<CorporateEventItem>(`/api/corporate-events/${id}/reopen`, {
    method: 'POST',
  });
}
