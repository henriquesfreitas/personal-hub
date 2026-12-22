/**
 * Auth context providing authentication state and actions to the component tree.
 * Restores session on mount via fetchCurrentAdmin(), handles 5s timeout for auth check,
 * reacts to global 401 session-expiry events, and clears TanStack Query cache on logout.
 */

import React, {
  createContext,
  useContext,
  useEffect,
  useState,
  useCallback,
} from 'react';
import { QueryClient } from '@tanstack/react-query';
import { setUnauthorizedHandler } from '../services/api-client';
import * as authApiClient from '../services/auth-api-client';
import type { AdminIdentity } from '../types/auth';

export interface AuthState {
  isAuthenticated: boolean;
  isLoading: boolean;
  admin: AdminIdentity | null;
}

interface AuthActions {
  login: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
}

export interface AuthContextValue extends AuthState, AuthActions {}

interface AuthProviderProps {
  children: React.ReactNode;
  queryClient: QueryClient;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  const timeout = new Promise<never>((_, reject) =>
    setTimeout(() => { reject(new Error('Timeout')); }, ms),
  );
  return Promise.race([promise, timeout]);
}

const AUTH_CHECK_TIMEOUT_MS = 5_000;
const LOGOUT_TIMEOUT_MS = 10_000;

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({
  children,
  queryClient,
}: AuthProviderProps): React.JSX.Element {
  const [state, setState] = useState<AuthState>({
    isAuthenticated: false,
    isLoading: true,
    admin: null,
  });

  // Register global 401 handler so mid-session expiry clears auth state and cached data.
  useEffect(() => {
    setUnauthorizedHandler(() => {
      setState({ isAuthenticated: false, isLoading: false, admin: null });
      queryClient.clear();
    });
    return () => {
      setUnauthorizedHandler(null);
    };
  }, [queryClient]);

  useEffect(() => {
    let cancelled = false;

    async function restoreSession(): Promise<void> {
      try {
        const { admin } = await withTimeout(
          authApiClient.fetchCurrentAdmin(),
          AUTH_CHECK_TIMEOUT_MS,
        );

        if (cancelled) return;

        setState({
          isAuthenticated: true,
          isLoading: false,
          admin: { id: admin.id, username: admin.username, permissions: admin.permissions },
        });
      } catch {
        if (cancelled) return;
        setState({ isAuthenticated: false, isLoading: false, admin: null });
      }
    }

    void restoreSession();

    return () => {
      cancelled = true;
    };
  }, []);

  const login = useCallback(
    async (username: string, password: string): Promise<void> => {
      const { admin } = await authApiClient.login(username, password);
      setState({
        isAuthenticated: true,
        isLoading: false,
        admin: { id: admin.id, username: admin.username, permissions: admin.permissions },
      });
    },
    [],
  );

  const logout = useCallback(async (): Promise<void> => {
    try {
      await withTimeout(authApiClient.logout(), LOGOUT_TIMEOUT_MS);
    } catch {
      // Network failure or timeout — still clean up locally
    } finally {
      setState({ isAuthenticated: false, isLoading: false, admin: null });
      queryClient.clear();
    }
  }, [queryClient]);

  const value: AuthContextValue = {
    ...state,
    login,
    logout,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
