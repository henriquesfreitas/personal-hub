import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import type { AppPermission, PrismaClient } from '../generated/prisma/client.js';
import { errorHandler } from '../middleware/error-middleware.js';
import { createNotificationRouter } from '../routes/notification-routes.js';
import { createNotificationSummaryService } from '../services/notification-summary-service.js';

function makeFakeDb() {
  return {
    corporateEvent: {
      count: vi.fn().mockResolvedValue(2),
    },
    concurso: {
      count: vi.fn().mockResolvedValue(3),
    },
    streamingTitle: {
      count: vi.fn().mockResolvedValue(1),
    },
    $queryRaw: vi.fn().mockResolvedValue([{ count: 4 }]),
  };
}

function buildApp(fakeDb: ReturnType<typeof makeFakeDb>) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const raw = req.header('x-permissions');
    req.adminId = 'admin-1';
    req.permissions = (raw ? raw.split(',').filter(Boolean) : []) as AppPermission[];
    next();
  });
  app.use('/api/notifications', createNotificationRouter({ db: fakeDb as unknown as PrismaClient }));
  app.use(errorHandler);
  return app;
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.restoreAllMocks());

describe('notification summary service & routes', () => {
  it('returns counts for all permitted modules and skips queries for unpermitted modules', async () => {
    const fakeDb = makeFakeDb();
    const service = createNotificationSummaryService(fakeDb as unknown as PrismaClient);

    const restricted = await service.getSummary(['BILLS_CONTROL', 'BUDGET']);
    expect(restricted).toEqual({
      investments: 0,
      concursos: 0,
      promotions: 0,
      streaming: 0,
    });
    expect(fakeDb.corporateEvent.count).not.toHaveBeenCalled();
    expect(fakeDb.concurso.count).not.toHaveBeenCalled();
    expect(fakeDb.$queryRaw).not.toHaveBeenCalled();
    expect(fakeDb.streamingTitle.count).not.toHaveBeenCalled();

    const partial = await service.getSummary(['INVESTMENTS', 'PROMOTIONS']);
    expect(partial).toEqual({
      investments: 2,
      concursos: 0,
      promotions: 4,
      streaming: 0,
    });
    expect(fakeDb.corporateEvent.count).toHaveBeenCalledWith({
      where: { status: 'PENDING' },
    });
    expect(fakeDb.$queryRaw).toHaveBeenCalledOnce();
    expect(fakeDb.concurso.count).not.toHaveBeenCalled();
    expect(fakeDb.streamingTitle.count).not.toHaveBeenCalled();
  });

  it('serves GET /api/notifications/summary with exact permission-scoped counts', async () => {
    const fakeDb = makeFakeDb();
    const res = await request(buildApp(fakeDb))
      .get('/api/notifications/summary')
      .set('x-permissions', 'INVESTMENTS,CONCURSOS,PROMOTIONS,ADMIN');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      investments: 2,
      concursos: 3,
      promotions: 4,
      streaming: 1,
    });
    expect(fakeDb.concurso.count).toHaveBeenCalledWith({
      where: {
        status: { in: ['OPEN', 'UPCOMING'] },
        isDismissed: false,
        notificationAt: { not: null },
        notificationSeenAt: null,
      },
    });
    expect(fakeDb.streamingTitle.count).toHaveBeenCalledWith({
      where: {
        inWatchlist: true,
        isViewed: false,
        platforms: { isEmpty: false },
        watchlistAvailableAt: { not: null },
        watchlistAvailableSeenAt: null,
      },
    });
  });
});
