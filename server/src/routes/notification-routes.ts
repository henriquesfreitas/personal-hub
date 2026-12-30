import { Router, type Request, type Response } from 'express';
import type { PrismaClient } from '../generated/prisma/client.js';
import { prisma as defaultPrisma } from '../lib/prisma-client.js';
import { createNotificationSummaryService } from '../services/notification-summary-service.js';

export interface NotificationRouterDeps {
  db?: PrismaClient;
}

/**
 * Global navigation notifications router mounted at `/api/notifications`
 * behind `authMiddleware`. Each module's count is filtered server-side by
 * `req.permissions`.
 */
export function createNotificationRouter(deps: NotificationRouterDeps = {}): Router {
  const db = deps.db ?? defaultPrisma;
  const service = createNotificationSummaryService(db);
  const router = Router();

  router.get('/summary', async (req: Request, res: Response) => {
    const permissions = req.permissions ?? [];
    res.json(await service.getSummary(permissions));
  });

  return router;
}
