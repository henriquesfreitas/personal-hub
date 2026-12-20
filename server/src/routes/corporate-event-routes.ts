import { Router, type Request, type Response } from 'express';
import type { PrismaClient } from '../generated/prisma/client.js';
import { prisma as defaultPrisma } from '../lib/prisma-client.js';
import {
  validateApproveCorporateEventInput,
  validateListCorporateEventsQuery,
} from '../validators/corporate-event-validator.js';
import {
  CorporateEventConflictError,
  CorporateEventNotFoundError,
  CorporateEventValidationError,
  createCorporateEventService,
} from '../services/corporate-events/corporate-event-service.js';
import {
  CorporateEventCheckAlreadyRunningError,
  reserveCorporateEventCheckRun,
  runCorporateEventCheck,
  type RunCorporateEventCheckOptions,
} from '../services/corporate-events/corporate-event-sync-service.js';

export interface CorporateEventRouterDeps {
  db?: PrismaClient;
  executeCheck?: (db: PrismaClient, options: RunCorporateEventCheckOptions) => Promise<unknown>;
}

export function createCorporateEventRouter(deps: CorporateEventRouterDeps = {}): Router {
  const db = deps.db ?? defaultPrisma;
  const executeCheck = deps.executeCheck ?? runCorporateEventCheck;
  const service = createCorporateEventService(db);
  const router = Router();

  /** GET /api/corporate-events — list events with live investment context & pendingCount. */
  router.get('/corporate-events', async (req: Request, res: Response) => {
    const queryValidation = validateListCorporateEventsQuery(req.query);
    if (!queryValidation.success) {
      res.status(400).json({ error: 'Invalid query parameters', details: queryValidation.errors });
      return;
    }

    const result = await service.listEvents(queryValidation.data);
    res.json(result);
  });

  /** POST /api/corporate-events/check — trigger an asynchronous manual check run (202 Accepted). */
  router.post('/corporate-events/check', async (_req: Request, res: Response) => {
    try {
      const reserved = await reserveCorporateEventCheckRun(db, 'MANUAL_UI');

      void executeCheck(db, {
        trigger: 'MANUAL_UI',
        existingRunId: reserved.id,
        notifyTelegram: false,
        allowEmailFallback: false,
      }).catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`[corporate-events] Manual check run ${reserved.id} failed: ${message}`);
      });

      res.status(202).json({
        run: {
          id: reserved.id,
          status: 'RUNNING',
          trigger: 'MANUAL_UI',
          startedAt: reserved.startedAt.toISOString(),
        },
      });
    } catch (error: unknown) {
      if (error instanceof CorporateEventCheckAlreadyRunningError) {
        res.status(409).json({
          error: error.message,
          activeRunId: error.activeRunId,
        });
        return;
      }
      throw error;
    }
  });

  /** GET /api/corporate-events/runs — list recent check runs with per-source logs. */
  router.get('/corporate-events/runs', async (req: Request, res: Response) => {
    const rawLimit = req.query['limit'];
    const parsedLimit =
      typeof rawLimit === 'string' && /^\d+$/.test(rawLimit)
        ? Number.parseInt(rawLimit, 10)
        : 10;
    const runs = await service.listRuns(parsedLimit);
    res.json({ runs });
  });

  /** POST /api/corporate-events/:id/approve — atomically apply selected adjustments + comment. */
  router.post('/corporate-events/:id/approve', async (req: Request, res: Response) => {
    const validation = validateApproveCorporateEventInput(req.body);
    if (!validation.success) {
      res.status(400).json({ error: 'Validation failed', details: validation.errors });
      return;
    }

    const id = req.params['id'] as string;
    try {
      const event = await service.approveEvent(id, validation.data);
      res.json(event);
    } catch (error: unknown) {
      if (error instanceof CorporateEventValidationError) {
        res.status(400).json({ error: error.message, details: error.details });
        return;
      }
      if (error instanceof CorporateEventNotFoundError) {
        res.status(404).json({ error: error.message });
        return;
      }
      if (error instanceof CorporateEventConflictError) {
        res.status(409).json({ error: error.message });
        return;
      }
      throw error;
    }
  });

  /** POST /api/corporate-events/:id/dismiss — dismiss a pending alert. */
  router.post('/corporate-events/:id/dismiss', async (req: Request, res: Response) => {
    const id = req.params['id'] as string;
    try {
      const event = await service.dismissEvent(id);
      res.json(event);
    } catch (error: unknown) {
      if (error instanceof CorporateEventNotFoundError) {
        res.status(404).json({ error: error.message });
        return;
      }
      if (error instanceof CorporateEventConflictError) {
        res.status(409).json({ error: error.message });
        return;
      }
      throw error;
    }
  });

  /** POST /api/corporate-events/:id/reopen — move a dismissed alert back to pending. */
  router.post('/corporate-events/:id/reopen', async (req: Request, res: Response) => {
    const id = req.params['id'] as string;
    try {
      const event = await service.reopenEvent(id);
      res.json(event);
    } catch (error: unknown) {
      if (error instanceof CorporateEventNotFoundError) {
        res.status(404).json({ error: error.message });
        return;
      }
      if (error instanceof CorporateEventConflictError) {
        res.status(409).json({ error: error.message });
        return;
      }
      throw error;
    }
  });

  return router;
}
