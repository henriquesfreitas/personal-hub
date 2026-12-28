import express, { Router, type Request, type Response } from 'express';
import type { PrismaClient } from '../generated/prisma/client.js';
import { prisma as defaultPrisma } from '../lib/prisma-client.js';
import { parseOrThrow, parseUuidParam } from '../lib/validation.js';
import {
  dismissWatchlistNotificationsSchema,
  importWatchlistCsvSchema,
  listStreamingTitlesQuerySchema,
  triggerStreamingSyncSchema,
  updateStreamingConfigSchema,
  updateStreamingTitleSchema,
} from '../validators/streaming-validator.js';
import { createStreamingService } from '../services/streaming/streaming-service.js';
import {
  importImdbWatchlistCsv,
  reserveStreamingSyncRun,
  runStreamingSync,
  type ImportImdbWatchlistCsvOptions,
  type RunStreamingSyncOptions,
} from '../services/streaming/streaming-sync-service.js';

export interface StreamingRouterDeps {
  db?: PrismaClient;
  executeSync?: (db: PrismaClient, options: RunStreamingSyncOptions) => Promise<unknown>;
  importCsv?: (
    db: PrismaClient,
    csvText: string,
    options?: ImportImdbWatchlistCsvOptions,
  ) => Promise<unknown>;
}

/**
 * Streaming Catalog & IMDb Watchlist router mounted at `/api/streaming`
 * behind `requirePermission('ADMIN')`.
 */
export function createStreamingRouter(deps: StreamingRouterDeps = {}): Router {
  const db = deps.db ?? defaultPrisma;
  const service = createStreamingService(db);
  const executeSync = deps.executeSync ?? runStreamingSync;
  const importCsv = deps.importCsv ?? importImdbWatchlistCsv;
  const router = Router();

  router.get('/titles', async (req: Request, res: Response) => {
    const query = parseOrThrow(
      listStreamingTitlesQuerySchema,
      req.query,
      'Invalid query parameters',
    );
    res.json(await service.listTitles(query));
  });

  router.patch('/titles/:id', async (req: Request, res: Response) => {
    const id = parseUuidParam(req.params['id'], 'id');
    const body = parseOrThrow(updateStreamingTitleSchema, req.body);
    res.json(await service.updateTitle(id, body));
  });

  router.get('/config', async (_req: Request, res: Response) => {
    res.json(await service.getConfig());
  });

  router.put('/config', async (req: Request, res: Response) => {
    const body = parseOrThrow(updateStreamingConfigSchema, req.body);
    res.json(await service.updateConfig(body));
  });

  router.post('/sync', async (req: Request, res: Response) => {
    const body = parseOrThrow(triggerStreamingSyncSchema, req.body, 'Invalid sync payload');
    const reserved = await reserveStreamingSyncRun(db, 'MANUAL_UI');

    void executeSync(db, {
      trigger: 'MANUAL_UI',
      scope: body.scope,
      existingRunId: reserved.id,
      notifyTelegramMode: 'WATCHLIST_ONLY',
      allowEmailFallback: false,
    }).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[streaming] Manual sync run ${reserved.id} failed: ${message}`);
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
      dismissWatchlistNotificationsSchema,
      req.body,
      'Invalid notification dismiss payload',
    );
    res.json(await service.dismissWatchlistNotifications(body.titleIds));
  });

  router.get('/runs', async (_req: Request, res: Response) => {
    res.json({ runs: await service.listRuns() });
  });

  router.post(
    '/watchlist/import-csv',
    express.json({ limit: '6mb' }),
    async (req: Request, res: Response) => {
      const body = parseOrThrow(importWatchlistCsvSchema, req.body);
      const result = await importCsv(db, body.csvText, {
        lookupAvailability: body.lookupAvailability,
      });
      res.json(result);
    },
  );

  return router;
}
