import { Router, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { AuthService } from '../services/auth-service.js';
import { createAuthMiddleware } from '../middleware/auth-middleware.js';
import { loginInputSchema } from '../validators/auth-validator.js';
import { parseOrThrow } from '../lib/validation.js';
import { getSessionCookieName, getSessionCookieOptions } from '../lib/session.js';

/**
 * Creates the auth router with login, logout, and session-check endpoints.
 * Mounted at `/api/auth` before global auth middleware so `/login` is public.
 */
export function createAuthRouter(authService: AuthService): Router {
  const router = Router();
  const authMiddleware = createAuthMiddleware({ authService });
  const logoutAuthMiddleware = createAuthMiddleware({ authService, refreshSessionCookie: false });
  const cookieName = getSessionCookieName();
  // Outer flood guard before schema parsing and bcrypt; authService still enforces
  // the stricter 5-failed-attempts / 15-minute credential lockout per IP.
  const loginRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 60,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many login attempts. Try again in 15 minutes.' },
  });

  router.post('/login', loginRateLimiter, async (req: Request, res: Response): Promise<void> => {
    const { username, password } = parseOrThrow(loginInputSchema, req.body);
    const clientIp = req.ip ?? '0.0.0.0';
    const { token, adminId, permissions } = await authService.authenticate(username, password, clientIp);

    res.cookie(cookieName, token, getSessionCookieOptions());
    res.status(200).json({ admin: { id: adminId, username, permissions } });
  });

  router.post(
    '/logout',
    logoutAuthMiddleware,
    async (req: Request, res: Response): Promise<void> => {
      const token: string | undefined = req.cookies[cookieName] as string | undefined;
      if (token) {
        await authService.invalidateSession(token);
      }
      res.cookie(cookieName, '', { maxAge: 0, httpOnly: true, secure: true, sameSite: 'strict' });
      res.status(204).end();
    },
  );

  router.get('/me', authMiddleware, (req: Request, res: Response): void => {
    res.status(200).json({
      admin: {
        id: req.adminId,
        username: req.adminUsername,
        permissions: req.permissions,
      },
    });
  });

  return router;
}
