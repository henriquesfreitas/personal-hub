import { createHash, randomBytes } from 'crypto';
import bcrypt from 'bcryptjs';
import type { AppPermission, PrismaClient } from '../generated/prisma/client.js';
import { isPrismaErrorCode, TooManyRequestsError, UnauthorizedError } from '../lib/errors.js';
import { createRateLimiter } from '../lib/rate-limiter.js';
import { getSessionExpiryDays } from '../lib/session.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface AuthServiceDeps {
  db: PrismaClient;
  /** Optional override for the constant-time dummy bcrypt hash (tests using low-cost hashes). */
  dummyPasswordHash?: string;
}

export interface LoginResult {
  token: string;
  adminId: string;
  username: string;
  permissions: AppPermission[];
}

export interface AuthService {
  authenticate(username: string, password: string, clientIp: string): Promise<LoginResult>;
  validateSession(
    token: string,
  ): Promise<{ adminId: string; username: string; permissions: AppPermission[] } | null>;
  invalidateSession(token: string): Promise<void>;
  pruneExpiredSessions(): Promise<number>;
  isRateLimited(clientIp: string): boolean;
  recordFailedAttempt(clientIp: string): void;
  clearFailedAttempts(clientIp: string): void;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const rateLimiter = createRateLimiter({
  maxAttempts: 5,
  windowMs: 15 * 60 * 1000,
  lockoutMs: 15 * 60 * 1000,
});

// Distributed brute-force guard keyed by normalized username across IPs.
const usernameRateLimiter = createRateLimiter({
  maxAttempts: 10,
  windowMs: 15 * 60 * 1000,
  lockoutMs: 15 * 60 * 1000,
});

/** Only persist sliding-window DB expiry updates once the stored expiry is >24h stale. */
export const SESSION_REFRESH_THRESHOLD_MS = 24 * 60 * 60 * 1000;
const PRUNE_INTERVAL_MS = 60 * 60 * 1000;
const LOGIN_LOCKOUT_SECONDS = 900;

/**
 * Valid cost-12 bcrypt hash used when the requested username does not exist so
 * login verification performs equivalent work and avoids username timing leaks.
 */
const DEFAULT_DUMMY_PASSWORD_HASH =
  '$2b$12$FXou1Q3/403n77mdgNDVxuL1k.p4Vi8K5y5PmHsB5imVVkh/Ahvg2';

/**
 * Computes the SHA-256 hex digest stored in `admin_sessions.token`.
 * Only the raw 256-bit random token is returned to the client cookie; the DB
 * never stores the raw session token at rest.
 */
export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

/**
 * Creates the auth service responsible for credential verification,
 * session lifecycle management, throttled sliding-window refreshes,
 * expired session pruning, and rate limiting.
 */
export function createAuthService(deps: AuthServiceDeps): AuthService {
  const { db, dummyPasswordHash = DEFAULT_DUMMY_PASSWORD_HASH } = deps;
  let lastPrunedAt = 0;

  function buildExpiresAt(): Date {
    return new Date(Date.now() + getSessionExpiryDays() * 24 * 60 * 60 * 1000);
  }

  /** Removes expired session rows from PostgreSQL. */
  async function pruneExpiredSessions(): Promise<number> {
    if (typeof (db.adminSession as { deleteMany?: unknown } | undefined)?.deleteMany !== 'function') {
      return 0;
    }
    const result = await db.adminSession.deleteMany({
      where: { expiresAt: { lt: new Date() } },
    });
    lastPrunedAt = Date.now();
    return result.count;
  }

  /**
   * Verifies credentials and issues a new session token.
   * Throws typed AppError subclasses on invalid credentials (401) or rate-limit breach (429).
   * Never returns or logs the password hash.
   */
  async function authenticate(
    username: string,
    password: string,
    clientIp: string,
  ): Promise<LoginResult> {
    const normalizedUsername = username.trim().toLowerCase();
    if (rateLimiter.isLimited(clientIp) || usernameRateLimiter.isLimited(normalizedUsername)) {
      throw new TooManyRequestsError(
        'Too many login attempts. Try again in 15 minutes.',
        LOGIN_LOCKOUT_SECONDS,
      );
    }

    // Reserve the attempt synchronously before async DB/bcrypt work so parallel
    // login bursts cannot race past the attempt limit; cleared on success below.
    rateLimiter.recordAttempt(clientIp);
    usernameRateLimiter.recordAttempt(normalizedUsername);

    const user = await db.adminUser.findUnique({
      where: { username },
      select: { id: true, username: true, passwordHash: true, permissions: true },
    });

    // Always run bcrypt.compare (against a cost-12 dummy hash when user is absent)
    // to prevent username enumeration via response timing differences.
    const passwordMatches = await bcrypt.compare(
      password,
      user?.passwordHash ?? dummyPasswordHash,
    );

    if (!user || !passwordMatches) {
      // Generic message — never reveal which field was wrong (Req 1.2, 6.2)
      throw new UnauthorizedError('Invalid credentials');
    }

    rateLimiter.reset(clientIp);
    usernameRateLimiter.reset(normalizedUsername);

    const token = randomBytes(32).toString('hex'); // 256-bit opaque token (Req 2.1)
    const tokenHash = hashSessionToken(token);
    const expiresAt = buildExpiresAt();

    await db.adminSession.create({
      data: { token: tokenHash, adminId: user.id, expiresAt },
    });

    if (Date.now() - lastPrunedAt >= PRUNE_INTERVAL_MS) {
      void pruneExpiredSessions().catch(() => {
        // Opportunistic cleanup must never block or fail a valid login.
      });
    }

    console.log(
      JSON.stringify({
        event: 'auth.login.success',
        adminId: user.id,
        clientIp,
        expiresAt: expiresAt.toISOString(),
      }),
    );

    return { token, adminId: user.id, username: user.username, permissions: user.permissions };
  }

  /**
   * Validates an existing session token and refreshes its DB expiry only when
   * stale by more than 24 hours to eliminate per-GET write amplification.
   * Returns null when the token is missing, expired, or not found.
   */
  async function validateSession(
    token: string,
  ): Promise<{ adminId: string; username: string; permissions: AppPermission[] } | null> {
    const tokenHash = hashSessionToken(token);
    const session = await db.adminSession.findUnique({
      where: { token: tokenHash },
      include: { admin: { select: { id: true, username: true, permissions: true } } },
    });

    if (!session || session.expiresAt <= new Date()) {
      return null;
    }

    const nextExpiresAt = buildExpiresAt();
    if (nextExpiresAt.getTime() - session.expiresAt.getTime() > SESSION_REFRESH_THRESHOLD_MS) {
      await db.adminSession.update({
        where: { token: tokenHash },
        data: { expiresAt: nextExpiresAt },
      });
    }

    return {
      adminId: session.adminId,
      username: session.admin.username,
      permissions: session.admin.permissions,
    };
  }

  /**
   * Deletes a session record by token.
   * Ignores Prisma P2025 ("record not found") so logout is idempotent while
   * propagating real database errors rather than silently leaving sessions active.
   */
  async function invalidateSession(token: string): Promise<void> {
    try {
      await db.adminSession.delete({ where: { token: hashSessionToken(token) } });
    } catch (err: unknown) {
      if (isPrismaErrorCode(err, 'P2025')) {
        return;
      }
      throw err;
    }
  }

  return {
    authenticate,
    validateSession,
    invalidateSession,
    pruneExpiredSessions,
    isRateLimited: (clientIp: string): boolean => rateLimiter.isLimited(clientIp),
    recordFailedAttempt: (clientIp: string): void => {
      rateLimiter.recordAttempt(clientIp);
    },
    clearFailedAttempts: (clientIp: string): void => {
      rateLimiter.reset(clientIp);
    },
  };
}
