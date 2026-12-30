import { useContext, useMemo } from 'react';
import { QueryClient, QueryClientContext, useQuery } from '@tanstack/react-query';
import { fetchNavNotificationSummary } from '@/services/notification-api-client';
import type { AppPermission } from '@/types/auth';
import type { AppRouteId } from '@/routes/manifest';
import { notificationsKeys } from './query-keys';

const NOTIFIABLE_PERMISSIONS: readonly AppPermission[] = [
  'INVESTMENTS',
  'CONCURSOS',
  'PROMOTIONS',
  'ADMIN',
];

// Lazily instantiated fallback client used only when rendered outside QueryClientProvider (e.g. isolated unit tests).
let fallbackQueryClient: QueryClient | null = null;
function getFallbackQueryClient(): QueryClient {
  fallbackQueryClient ??= new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity } },
  });
  return fallbackQueryClient;
}

export type NavNotificationCounts = Partial<Record<AppRouteId, number>>;

export function useNavNotifications(
  permissions: readonly AppPermission[] | undefined,
  enabled = true,
): NavNotificationCounts {
  const contextClient = useContext(QueryClientContext);
  const hasNotifiablePermission = Boolean(
    permissions?.some((perm) => NOTIFIABLE_PERMISSIONS.includes(perm)),
  );
  const shouldFetch = enabled && Boolean(contextClient) && hasNotifiablePermission;

  const { data } = useQuery(
    {
      queryKey: notificationsKeys.summary,
      queryFn: ({ signal }) => fetchNavNotificationSummary(signal),
      enabled: shouldFetch,
      staleTime: 60_000,
      refetchOnWindowFocus: true,
      retry: false,
    },
    contextClient ?? getFallbackQueryClient(),
  );

  return useMemo<NavNotificationCounts>(() => {
    if (!data) return {};
    return {
      investments: data.investments,
      concursos: data.concursos,
      promotions: data.promotions,
      streaming: data.streaming,
    };
  }, [data]);
}
