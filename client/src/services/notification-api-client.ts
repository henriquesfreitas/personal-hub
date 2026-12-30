import { request } from './api-client';

export interface NavNotificationSummary {
  investments: number;
  concursos: number;
  promotions: number;
  streaming: number;
}

export function fetchNavNotificationSummary(
  signal?: AbortSignal,
): Promise<NavNotificationSummary> {
  return request<NavNotificationSummary>(
    '/api/notifications/summary',
    signal ? { signal } : {},
  );
}
