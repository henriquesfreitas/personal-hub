import type { CookieOptions } from 'express';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Default session lifetime in days when `SESSION_EXPIRY_DAYS` is unset or invalid. */
const DEFAULT_SESSION_EXPIRY_DAYS = 90;

const DEFAULT_SESSION_COOKIE_NAME = 'finance_session';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Resolves the session lifetime in days from `SESSION_EXPIRY_DAYS`.
 * Honours any positive integer value and falls back to 90 days when unset or invalid.
 */
export function getSessionExpiryDays(): number {
  const raw = process.env['SESSION_EXPIRY_DAYS']?.trim() ?? '';

  if (!/^\d+$/.test(raw)) {
    return DEFAULT_SESSION_EXPIRY_DAYS;
  }

  const configured = Number.parseInt(raw, 10);

  if (!Number.isSafeInteger(configured) || configured < 1) {
    return DEFAULT_SESSION_EXPIRY_DAYS;
  }

  return configured;
}

/**
 * Returns the session cookie name, honouring `SESSION_COOKIE_NAME`.
 */
export function getSessionCookieName(): string {
  return process.env['SESSION_COOKIE_NAME'] ?? DEFAULT_SESSION_COOKIE_NAME;
}

/**
 * Returns the shared attributes for issuing or refreshing the session cookie.
 */
export function getSessionCookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    maxAge: getSessionExpiryDays() * MS_PER_DAY,
  };
}
