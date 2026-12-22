import { Router, type Request, type Response } from 'express';
import type { Prisma, PrismaClient } from '../generated/prisma/client.js';
import { NotFoundError } from '../lib/errors.js';
import { prisma as defaultPrisma } from '../lib/prisma-client.js';
import { parseOrThrow, parseUuidParam } from '../lib/validation.js';
import {
  listConcursosQuerySchema,
  updateConcursoSchema,
} from '../validators/concurso-validator.js';
import {
  recoverStaleRunningRuns,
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
  const executeSearch = deps.executeSearch ?? runConcursoSearch;
  const router = Router();

  router.get('/', async (req: Request, res: Response) => {
    const { status, locationScope, includeDismissed, favoritesOnly, search } = parseOrThrow(
      listConcursosQuerySchema,
      req.query,
      'Invalid query parameters',
    );

    await recoverStaleRunningRuns(db);

    const where: Prisma.ConcursoWhereInput = {};
    if (!includeDismissed) {
      where.isDismissed = false;
    }
    if (status === 'ACTIVE') {
      where.status = { in: ['OPEN', 'UPCOMING'] };
    } else if (status !== 'ALL') {
      where.status = status;
    }
    if (locationScope !== 'ALL') {
      where.locationScope = locationScope;
    }
    if (favoritesOnly) {
      where.isFavorite = true;
    }
    if (search) {
      where.OR = [
        { title: { contains: search, mode: 'insensitive' } },
        { organization: { contains: search, mode: 'insensitive' } },
        { city: { contains: search, mode: 'insensitive' } },
        { banca: { contains: search, mode: 'insensitive' } },
        { notes: { contains: search, mode: 'insensitive' } },
        { aiSummary: { contains: search, mode: 'insensitive' } },
      ];
    }

    const [items, allCountsRows, activeRun] = await Promise.all([
      db.concurso.findMany({
        where,
        orderBy: [
          { isFavorite: 'desc' },
          { status: 'asc' },
          { registrationEnd: 'asc' },
          { firstSeenAt: 'desc' },
        ],
      }),
      db.concurso.findMany({
        select: { status: true, isFavorite: true, isDismissed: true },
      }),
      db.concursoSearchRun.findFirst({
        where: { status: 'RUNNING' },
        orderBy: { startedAt: 'desc' },
        select: { id: true, status: true, trigger: true, startedAt: true },
      }),
    ]);

    const counts = {
      open: 0,
      upcoming: 0,
      closed: 0,
      favorites: 0,
      dismissed: 0,
      totalActive: 0,
    };

    for (const row of allCountsRows) {
      if (row.isDismissed) {
        counts.dismissed += 1;
        continue;
      }
      counts.totalActive += 1;
      if (row.status === 'OPEN') counts.open += 1;
      else if (row.status === 'UPCOMING') counts.upcoming += 1;
      else counts.closed += 1;
      if (row.isFavorite) counts.favorites += 1;
    }

    res.json({ items, counts, activeRun });
  });

  router.get('/runs', async (_req: Request, res: Response) => {
    await recoverStaleRunningRuns(db);

    const runs = await db.concursoSearchRun.findMany({
      orderBy: { startedAt: 'desc' },
      take: 10,
      include: {
        sourceLogs: {
          orderBy: { sourceKey: 'asc' },
        },
      },
    });

    res.json({ runs });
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

  router.patch('/:id', async (req: Request, res: Response) => {
    const id = parseUuidParam(req.params['id'], 'id');
    const body = parseOrThrow(updateConcursoSchema, req.body);

    const existing = await db.concurso.findUnique({
      where: { id },
      select: { id: true, status: true, closedAt: true },
    });

    if (!existing) {
      throw new NotFoundError('Concurso not found');
    }

    const data: Prisma.ConcursoUpdateInput = {};
    if (body.isFavorite !== undefined) data.isFavorite = body.isFavorite;
    if (body.isDismissed !== undefined) data.isDismissed = body.isDismissed;
    if (body.notes !== undefined) {
      data.notes = body.notes && body.notes.length > 0 ? body.notes : null;
    }
    if (body.status !== undefined) {
      data.status = body.status;
      if (body.status === 'CLOSED') {
        data.closedAt = existing.closedAt ?? new Date();
      } else {
        data.closedAt = null;
        data.missedFullRunsCount = 0;
      }
    }

    const updated = await db.concurso.update({ where: { id }, data });
    res.json(updated);
  });

  return router;
}
