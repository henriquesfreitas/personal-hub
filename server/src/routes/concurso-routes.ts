import { Router, type Request, type Response } from 'express';
import type { PrismaClient } from '../generated/prisma/client.js';
import { prisma as defaultPrisma } from '../lib/prisma-client.js';
import { parseOrThrow, parseUuidParam } from '../lib/validation.js';
import {
  dismissConcursoNotificationsSchema,
  listConcursosQuerySchema,
  updateConcursoSchema,
} from '../validators/concurso-validator.js';
import { createConcursoService } from '../services/concursos/concurso-service.js';
import {
  reserveConcursoSearchRun,
  runConcursoSearch,
  type RunConcursoSearchOptions,
} from '../services/concursos/concurso-sync-service.js';

export interface ConcursoRouterDeps {
  db?: PrismaClient;
  executeSearch?: (db: PrismaClient, options: RunConcursoSearchOptions) => Promise<unknown>;
}

/**
 * Concursos router mounted at `/api/concursos` behind `requirePermission('CONCURSOS')`.
 */
export function createConcursoRouter(deps: ConcursoRouterDeps = {}): Router {
  const db = deps.db ?? defaultPrisma;
  const service = createConcursoService(db);
  const executeSearch = deps.executeSearch ?? runConcursoSearch;
  const router = Router();

  router.get('/', async (req: Request, res: Response) => {
    const query = parseOrThrow(listConcursosQuerySchema, req.query, 'Invalid query parameters');
    res.json(await service.listConcursos(query));
  });

  router.get('/runs', async (_req: Request, res: Response) => {
    res.json({ runs: await service.listRuns() });
  });

  router.post('/runs', async (_req: Request, res: Response) => {
    const reserved = await reserveConcursoSearchRun(db, 'MANUAL_UI');

    // Fire and forget so the HTTP request never hits Nginx's 60s proxy timeout.
    void executeSearch(db, {
      trigger: 'MANUAL_UI',
      existingRunId: reserved.id,
      notifyTelegram: false,
      allowEmailFallback: false,
    }).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[concursos] Manual search run ${reserved.id} failed: ${message}`);
    });

    res.status(202).json({
      run: {
        id: reserved.id,
        status: 'RUNNING',
        trigger: 'MANUAL_UI',
        startedAt: reserved.startedAt,
      },
    });
  });

  router.post('/notifications/dismiss', async (req: Request, res: Response) => {
    const body = parseOrThrow(
      dismissConcursoNotificationsSchema,
      req.body ?? {},
      'Invalid notification dismiss payload',
    );
    res.json(await service.dismissNotifications(body.ids));
  });

  router.patch('/:id', async (req: Request, res: Response) => {
    const id = parseUuidParam(req.params['id'], 'id');
    const body = parseOrThrow(updateConcursoSchema, req.body);
    res.json(await service.updateConcurso(id, body));
  });

  return router;
}
