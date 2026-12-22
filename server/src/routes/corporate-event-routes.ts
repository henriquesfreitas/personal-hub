import { Router, type Request, type Response } from 'express';
import type { PrismaClient } from '../generated/prisma/client.js';
import { prisma as defaultPrisma } from '../lib/prisma-client.js';
import { parseOrThrow, parseUuidParam } from '../lib/validation.js';
import {
  approveCorporateEventSchema,
  listCorporateEventsQuerySchema,
} from '../validators/corporate-event-validator.js';
import { createCorporateEventService } from '../services/corporate-events/corporate-event-service.js';
import {
  reserveCorporateEventCheckRun,
  runCorporateEventCheck,
  type RunCorporateEventCheckOptions,
} from '../services/corporate-events/corporate-event-sync-service.js';
import type { ApproveCorporateEventInput } from '../types/corporate-event.js';

export interface CorporateEventRouterDeps {
  db?: PrismaClient;
  executeCheck?: (db: PrismaClient, options: RunCorporateEventCheckOptions) => Promise<unknown>;
}

/**
 * Corporate events router mounted at `/api/corporate-events`
 * behind `requirePermission('INVESTMENTS')`.
 */
export function createCorporateEventRouter(deps: CorporateEventRouterDeps = {}): Router {
  const db = deps.db ?? defaultPrisma;
  const executeCheck = deps.executeCheck ?? runCorporateEventCheck;
  const service = createCorporateEventService(db);
  const router = Router();

  router.get('/', async (req: Request, res: Response) => {
    const query = parseOrThrow(
      listCorporateEventsQuerySchema,
      req.query,
      'Invalid query parameters',
    );
    res.json(await service.listEvents(query));
  });

  router.post('/check', async (_req: Request, res: Response) => {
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
  });

  router.get('/runs', async (req: Request, res: Response) => {
    const rawLimit = req.query['limit'];
    const parsedLimit =
      typeof rawLimit === 'string' && /^\d+$/.test(rawLimit)
        ? Number.parseInt(rawLimit, 10)
        : 10;
    const runs = await service.listRuns(parsedLimit);
    res.json({ runs });
  });

  router.post('/:id/approve', async (req: Request, res: Response) => {
    const id = parseUuidParam(req.params['id'], 'id');
    const parsed = parseOrThrow(approveCorporateEventSchema, req.body);
    const input: ApproveCorporateEventInput = {
      ...parsed,
      orderPrice: parsed.applyOrder && parsed.orderType === 'SPLIT' ? 0 : parsed.orderPrice,
    };
    res.json(await service.approveEvent(id, input));
  });

  router.post('/:id/dismiss', async (req: Request, res: Response) => {
    const id = parseUuidParam(req.params['id'], 'id');
    res.json(await service.dismissEvent(id));
  });

  router.post('/:id/reopen', async (req: Request, res: Response) => {
    const id = parseUuidParam(req.params['id'], 'id');
    res.json(await service.reopenEvent(id));
  });

  return router;
}
