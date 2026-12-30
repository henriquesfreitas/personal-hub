import { request } from './api-client';
import type {
  ConcursoItem,
  ConcursoRunsResponse,
  ConcursosListResponse,
  DismissConcursoNotificationsResponse,
  ListConcursosFilters,
  TriggerConcursoRunResponse,
  UpdateConcursoPayload,
} from '../types/concurso';

export function fetchConcursos(
  filters: ListConcursosFilters = {},
  signal?: AbortSignal,
): Promise<ConcursosListResponse> {
  const params = new URLSearchParams();
  if (filters.status && filters.status !== 'ALL') params.set('status', filters.status);
  if (filters.locationScope && filters.locationScope !== 'ALL') {
    params.set('locationScope', filters.locationScope);
  }
  if (filters.includeDismissed) params.set('includeDismissed', 'true');
  if (filters.favoritesOnly) params.set('favoritesOnly', 'true');
  if (filters.search?.trim()) params.set('search', filters.search.trim());

  const query = params.toString();
  return request<ConcursosListResponse>(
    `/api/concursos${query ? `?${query}` : ''}`,
    signal ? { signal } : {},
  );
}

export function updateConcurso(id: string, payload: UpdateConcursoPayload): Promise<ConcursoItem> {
  return request<ConcursoItem>(`/api/concursos/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export function fetchConcursoRuns(): Promise<ConcursoRunsResponse> {
  return request<ConcursoRunsResponse>('/api/concursos/runs');
}

export function triggerConcursoSearch(): Promise<TriggerConcursoRunResponse> {
  return request<TriggerConcursoRunResponse>('/api/concursos/runs', {
    method: 'POST',
  });
}

export function dismissConcursoNotifications(
  ids?: string[],
): Promise<DismissConcursoNotificationsResponse> {
  return request<DismissConcursoNotificationsResponse>('/api/concursos/notifications/dismiss', {
    method: 'POST',
    body: JSON.stringify(ids && ids.length > 0 ? { ids } : {}),
  });
}
