import { createHash, randomBytes } from 'crypto';
import bcrypt from 'bcryptjs';
import type { AppPermission, PrismaClient } from '../generated/prisma/client.js';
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
  validateSession(token: string): Promise<{ adminId: string; username: string; permissions: AppPermission[] } | null>;
  invalidateSession(token: string): Promise<void>;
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
 * session lifecycle management, and rate limiting.
 *
 * @example
 *   const authService = createAuthService({ db: prisma });
 *   const { token } = await authService.authenticate('admin', 'password', '127.0.0.1');
 */
export function createAuthService(deps: AuthServiceDeps): AuthService {
  const { db, dummyPasswordHash = DEFAULT_DUMMY_PASSWORD_HASH } = deps;

  function buildExpiresAt(): Date {
    return new Date(Date.now() + getSessionExpiryDays() * 24 * 60 * 60 * 1000);
  }

  /**
   * Verifies credentials and issues a new session token.
   * Throws on invalid credentials or rate-limit breach.
   * Never returns or logs the password hash.
   */
  async function authenticate(
    username: string,
    password: string,
    clientIp: string,
  ): Promise<LoginResult> {
    if (rateLimiter.isLimited(clientIp)) {
      throw new Error('Too many login attempts. Try again in 15 minutes.');
    }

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
      rateLimiter.recordAttempt(clientIp);
      // Generic message — never reveal which field was wrong (Req 1.2, 6.2)
      throw new Error('Invalid credentials');
    }

    rateLimiter.reset(clientIp);

    const token = randomBytes(32).toString('hex'); // 256-bit opaque token (Req 2.1)
    const tokenHash = hashSessionToken(token);
    const expiresAt = buildExpiresAt();

    await db.adminSession.create({
      data: { token: tokenHash, adminId: user.id, expiresAt },
    });

    console.log(
      JSON.stringify({
        event: 'auth.login.success',
        adminId: user.id,
        clientIp,
        expiresAt: expiresAt.toISOString(),
        // passwordHash intentionally omitted (Req 6.5)
      }),
    );

    return { token, adminId: user.id, username: user.username, permissions: user.permissions };
  }

  /**
   * Validates an existing session token and refreshes its expiry (sliding window).
   * Returns null when the token is missing, expired, or not found.
   */
  async function validateSession(token: string): Promise<{ adminId: string; username: string; permissions: AppPermission[] } | null> {
    const tokenHash = hashSessionToken(token);
    const session = await db.adminSession.findUnique({
      where: { token: tokenHash },
      include: { admin: { select: { id: true, username: true, permissions: true } } },
    });

    if (!session || session.expiresAt < new Date()) {
      return null;
    }

    // Sliding-window refresh — extend expiry on every successful validation (Req 2.2)
    const expiresAt = buildExpiresAt();
    await db.adminSession.update({
      where: { token: tokenHash },
      data: { expiresAt },
    });

    return {
      adminId: session.adminId,
      username: session.admin.username,
      permissions: session.admin.permissions,
    };
  }

  /**
   * Deletes a session record by token.
   * Silently ignores "record not found" errors so logout is idempotent.
   */
  async function invalidateSession(token: string): Promise<void> {
    try {
      await db.adminSession.delete({ where: { token: hashSessionToken(token) } });
    } catch {
      // Swallow "record not found" — idempotent logout (Req 5.2)
    }
  }

  return {
    authenticate,
    validateSession,
    invalidateSession,
    isRateLimited: (clientIp: string): boolean => rateLimiter.isLimited(clientIp),
    recordFailedAttempt: (clientIp: string): void => rateLimiter.recordAttempt(clientIp),
    clearFailedAttempts: (clientIp: string): void => rateLimiter.reset(clientIp),
  };
}
