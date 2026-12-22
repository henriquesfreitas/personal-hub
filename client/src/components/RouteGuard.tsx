import React, { useEffect } from 'react';
import { Navigate, useLocation } from 'react-router';
import { useAuth } from '../contexts/auth-context';
import { getSafeReturnTo } from '../lib/safe-return-to';
import {
  LOGIN_PATH,
  canAccessPath,
  getDefaultPathForPermissions,
} from '../routes/manifest';
import type { AppPermission } from '../types/auth';

export function FullPageSpinner(): React.JSX.Element {
  return (
    <div className="flex h-screen items-center justify-center bg-background">
      <div
        role="status"
        aria-label="Loading"
        className="h-8 w-8 animate-spin rounded-full border-4 border-muted-foreground border-t-transparent"
      />
    </div>
  );
}

/**
 * Thin abstraction over browser location/navigation APIs for unit tests that
 * verify redirect logic without mutating jsdom's non-configurable `window.location`.
 */
export interface LocationService {
  getPathname(): string;
  getSearch(): string;
  replace(url: string): void;
}

export const windowLocationService: LocationService = {
  getPathname: () => window.location.pathname,
  getSearch: () => window.location.search,
  replace: (url: string) => { window.location.replace(url); },
};

interface ResolveRouteRedirectParams {
  isAuthenticated: boolean;
  permissions: readonly AppPermission[] | undefined;
  pathname: string;
  search: string;
  origin: string;
}

export function resolveRouteRedirect({
  isAuthenticated,
  permissions,
  pathname,
  search,
  origin,
}: ResolveRouteRedirectParams): string | null {
  const isOnLoginPage = pathname === LOGIN_PATH;

  if (!isAuthenticated && !isOnLoginPage) {
    const returnTo = encodeURIComponent(pathname + search);
    return `${LOGIN_PATH}?returnTo=${returnTo}`;
  }

  if (isAuthenticated && isOnLoginPage) {
    const params = new URLSearchParams(search);
    const safeReturnTo = getSafeReturnTo(params.get('returnTo'), origin);
    const returnPath = safeReturnTo?.split(/[?#]/, 1)[0];
    if (safeReturnTo && returnPath && canAccessPath(returnPath, permissions)) {
      return safeReturnTo;
    }
    return getDefaultPathForPermissions(permissions);
  }

  if (isAuthenticated && !canAccessPath(pathname, permissions)) {
    return getDefaultPathForPermissions(permissions);
  }

  return null;
}

interface RouteGuardProps {
  children: React.ReactNode;
  /** Optional injectable location service for isolated unit tests. */
  locationService?: LocationService;
}

function InjectableRouteGuard({
  children,
  locationService,
}: {
  children: React.ReactNode;
  locationService: LocationService;
}): React.JSX.Element {
  const { isAuthenticated, isLoading, admin } = useAuth();
  const pathname = locationService.getPathname();
  const search = locationService.getSearch();
  const redirectTarget = isLoading
    ? null
    : resolveRouteRedirect({
        isAuthenticated,
        permissions: admin?.permissions,
        pathname,
        search,
        origin: window.location.origin,
      });

  useEffect(() => {
    if (redirectTarget !== null) {
      locationService.replace(redirectTarget);
    }
  }, [locationService, redirectTarget]);

  if (isLoading || redirectTarget !== null) {
    return <FullPageSpinner />;
  }

  return <>{children}</>;
}

function RouterRouteGuard({ children }: { children: React.ReactNode }): React.JSX.Element {
  const { isAuthenticated, isLoading, admin } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return <FullPageSpinner />;
  }

  const redirectTarget = resolveRouteRedirect({
    isAuthenticated,
    permissions: admin?.permissions,
    pathname: location.pathname,
    search: location.search,
    origin: window.location.origin,
  });

  if (redirectTarget !== null) {
    return <Navigate to={redirectTarget} replace />;
  }

  return <>{children}</>;
}

export function RouteGuard({ children, locationService }: RouteGuardProps): React.JSX.Element {
  if (locationService) {
    return (
      <InjectableRouteGuard locationService={locationService}>{children}</InjectableRouteGuard>
    );
  }
  return <RouterRouteGuard>{children}</RouterRouteGuard>;
}
