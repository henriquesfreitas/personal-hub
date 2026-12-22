import React, { lazy } from 'react';
import {
  Film,
  GraduationCap,
  Newspaper,
  Receipt,
  Tag,
  TrendingUp,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import type { AppLanguage } from '@/i18n/language';
import type { AppPermission } from '@/types/auth';

export const LOGIN_PATH = '/login';

export type AppRouteId =
  | 'investments'
  | 'bills-control'
  | 'budgets'
  | 'concursos'
  | 'promotions'
  | 'news'
  | 'streaming';

export interface AppRouteDefinition {
  id: AppRouteId;
  path: string;
  permission: AppPermission;
  icon: LucideIcon;
  labels: Record<AppLanguage, string>;
  component: React.LazyExoticComponent<React.ComponentType>;
}

export const LazyLoginPage = lazy(() =>
  import('@/pages/LoginPage').then((module) => ({ default: module.LoginPage })),
);

/**
 * Single source of truth for protected routes, permissions, navigation labels,
 * lazy page chunks, and default post-login fallback ordering.
 */
export const APP_ROUTES: readonly AppRouteDefinition[] = [
  {
    id: 'investments',
    path: '/',
    permission: 'INVESTMENTS',
    icon: TrendingUp,
    labels: { en: 'Investments', pt: 'Investimentos' },
    component: lazy(() =>
      import('@/pages/HomePage').then((module) => ({ default: module.HomePage })),
    ),
  },
  {
    id: 'bills-control',
    path: '/bills-control',
    permission: 'BILLS_CONTROL',
    icon: Receipt,
    labels: { en: 'Bills Control', pt: 'Controle de contas' },
    component: lazy(() =>
      import('@/pages/BillsControlPage').then((module) => ({ default: module.BillsControlPage })),
    ),
  },
  {
    id: 'budgets',
    path: '/budgets',
    permission: 'BUDGET',
    icon: Wallet,
    labels: { en: 'Budgets', pt: 'Orçamentos' },
    component: lazy(() =>
      import('@/pages/BudgetsPage').then((module) => ({ default: module.BudgetsPage })),
    ),
  },
  {
    id: 'concursos',
    path: '/concursos',
    permission: 'CONCURSOS',
    icon: GraduationCap,
    labels: { en: 'Public Exams', pt: 'Concursos' },
    component: lazy(() =>
      import('@/pages/ConcursosPage').then((module) => ({ default: module.ConcursosPage })),
    ),
  },
  {
    id: 'promotions',
    path: '/promotions',
    permission: 'PROMOTIONS',
    icon: Tag,
    labels: { en: 'Promotions', pt: 'Promoções' },
    component: lazy(() =>
      import('@/pages/PromotionsPage').then((module) => ({ default: module.PromotionsPage })),
    ),
  },
  {
    id: 'news',
    path: '/news',
    permission: 'ADMIN',
    icon: Newspaper,
    labels: { en: 'News', pt: 'Notícias' },
    component: lazy(() =>
      import('@/pages/NewsPage').then((module) => ({ default: module.NewsPage })),
    ),
  },
  {
    id: 'streaming',
    path: '/streaming',
    permission: 'ADMIN',
    icon: Film,
    labels: { en: 'Streaming', pt: 'Streaming' },
    component: lazy(() =>
      import('@/pages/StreamingPage').then((module) => ({ default: module.StreamingPage })),
    ),
  },
];

export function hasPermission(
  permissions: readonly AppPermission[] | undefined,
  permission: AppPermission,
): boolean {
  return permissions?.includes(permission) ?? false;
}

export function getRouteByPath(pathname: string): AppRouteDefinition | undefined {
  return APP_ROUTES.find((route) => route.path === pathname);
}

export function getRequiredPermissionForPath(pathname: string): AppPermission {
  return getRouteByPath(pathname)?.permission ?? 'INVESTMENTS';
}

export function canAccessPath(
  pathname: string,
  permissions: readonly AppPermission[] | undefined,
): boolean {
  if (pathname === LOGIN_PATH) return false;
  return hasPermission(permissions, getRequiredPermissionForPath(pathname));
}

export function getDefaultPathForPermissions(
  permissions: readonly AppPermission[] | undefined,
): string {
  const firstAllowed = APP_ROUTES.find((route) => hasPermission(permissions, route.permission));
  return firstAllowed?.path ?? LOGIN_PATH;
}
