import { request } from './api-client';
import type { AdminIdentity, AppPermission, AuthResponse } from '../types/auth';

export type { AdminIdentity, AppPermission, AuthResponse };

/**
 * Authenticates with username and password.
 * On success the server sets an httpOnly session cookie.
 * POST /api/auth/login
 */
export function login(username: string, password: string): Promise<AuthResponse> {
  return request<AuthResponse>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username, password }),
    skipAuthHandler: true,
  });
}

/**
 * Invalidates the current session and clears the session cookie.
 * POST /api/auth/logout
 */
export async function logout(): Promise<void> {
  await request<undefined>('/api/auth/logout', {
    method: 'POST',
    skipAuthHandler: true,
  });
}

/**
 * Returns the currently authenticated admin's identity by validating the session cookie.
 * Used to restore auth state on page load.
 * GET /api/auth/me
 */
export function fetchCurrentAdmin(): Promise<AuthResponse> {
  return request<AuthResponse>('/api/auth/me', {
    skipAuthHandler: true,
  });
}
