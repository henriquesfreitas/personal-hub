import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import type { AppPermission, PrismaClient } from '../generated/prisma/client.js';
import { errorHandler } from '../middleware/error-middleware.js';
import { createConcursoRouter } from '../routes/concurso-routes.js';
import { requirePermission } from '../middleware/permission-middleware.js';

function makeFakeDb() {
  return {
    concurso: {
      findMany: vi.fn(),
      groupBy: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    concursoSearchRun: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
  };
}

function buildApp(fakeDb: ReturnType<typeof makeFakeDb>, executeSearch = vi.fn().mockResolvedValue(undefined)) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.adminId = req.header('x-admin-id') ?? 'admin-1';
    req.permissions = (req.header('x-permissions')?.split(',') ?? ['CONCURSOS']) as AppPermission[];
    next();
  });
  app.use('/api/concursos', requirePermission('CONCURSOS'), createConcursoRouter({ db: fakeDb as unknown as PrismaClient, executeSearch }));
  app.use(errorHandler);
  return app;
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.restoreAllMocks());

describe('concurso routes', () => {
  it('rejects requests without CONCURSOS permission with 403', async () => {
    const fakeDb = makeFakeDb();
    const res = await request(buildApp(fakeDb))
      .get('/api/concursos')
      .set('x-permissions', 'INVESTMENTS,BILLS_CONTROL,BUDGET,ADMIN');

    expect(res.status).toBe(403);
    expect(fakeDb.concurso.findMany).not.toHaveBeenCalled();
  });

  it('lists concursos with SQL groupBy summary counts, unreadNotifications, and activeRun without write queries', async () => {
    const fakeDb = makeFakeDb();
    fakeDb.concurso.findMany
      .mockResolvedValueOnce([
        { id: 'c-1', title: 'CIASC SC', status: 'OPEN', isFavorite: true, isDismissed: false },
      ])
      .mockResolvedValueOnce([
        { id: 'c-1', title: 'CIASC SC', status: 'OPEN', notificationAt: '2026-12-30T10:00:00.000Z', notificationSeenAt: null },
      ]);
    fakeDb.concurso.groupBy.mockResolvedValueOnce([
      { status: 'OPEN', isFavorite: true, isDismissed: false, _count: { _all: 1 } },
      { status: 'UPCOMING', isFavorite: false, isDismissed: false, _count: { _all: 1 } },
      { status: 'CLOSED', isFavorite: false, isDismissed: false, _count: { _all: 1 } },
      { status: 'OPEN', isFavorite: false, isDismissed: true, _count: { _all: 1 } },
    ]);
    fakeDb.concursoSearchRun.findFirst.mockResolvedValueOnce(null);

    const res = await request(buildApp(fakeDb)).get('/api/concursos?status=OPEN&locationScope=SANTA_CATARINA');

    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.unreadNotifications).toHaveLength(1);
    expect(res.body.counts).toEqual({
      open: 1,
      upcoming: 1,
      closed: 1,
      favorites: 1,
      dismissed: 1,
      totalActive: 3,
    });
    expect(fakeDb.concurso.groupBy).toHaveBeenCalledOnce();
    expect(fakeDb.concursoSearchRun.updateMany).not.toHaveBeenCalled();
  });

  it('filters to both OPEN and UPCOMING when status=ACTIVE is requested', async () => {
    const fakeDb = makeFakeDb();
    fakeDb.concurso.findMany
      .mockResolvedValueOnce([
        { id: 'c-1', title: 'CIASC SC', status: 'OPEN', isFavorite: false, isDismissed: false },
        { id: 'c-2', title: 'SERPRO', status: 'UPCOMING', isFavorite: false, isDismissed: false },
      ])
      .mockResolvedValueOnce([]);
    fakeDb.concurso.groupBy.mockResolvedValueOnce([
      { status: 'OPEN', isFavorite: false, isDismissed: false, _count: { _all: 1 } },
      { status: 'UPCOMING', isFavorite: false, isDismissed: false, _count: { _all: 1 } },
      { status: 'CLOSED', isFavorite: false, isDismissed: false, _count: { _all: 1 } },
    ]);
    fakeDb.concursoSearchRun.findFirst.mockResolvedValueOnce(null);

    const res = await request(buildApp(fakeDb)).get('/api/concursos?status=ACTIVE');

    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(2);
    expect(fakeDb.concurso.findMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: expect.objectContaining({
          isDismissed: false,
          status: { in: ['OPEN', 'UPCOMING'] },
        }),
      }),
    );
  });

  it('updates favorite, notes, and manual status via PATCH /api/concursos/:id', async () => {
    const concursoId = '00000000-0000-4000-8000-000000000001';
    const fakeDb = makeFakeDb();
    fakeDb.concurso.findUnique.mockResolvedValueOnce({
      id: concursoId,
      status: 'OPEN',
      closedAt: null,
      notificationSeenAt: null,
    });
    fakeDb.concurso.update.mockResolvedValueOnce({
      id: concursoId,
      status: 'CLOSED',
      isFavorite: true,
      notes: 'Estudar redes',
    });

    const res = await request(buildApp(fakeDb))
      .patch(`/api/concursos/${concursoId}`)
      .send({ isFavorite: true, notes: ' Estudar redes ', status: 'CLOSED' });

    expect(res.status).toBe(200);
    expect(fakeDb.concurso.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: concursoId },
        data: expect.objectContaining({
          isFavorite: true,
          notes: 'Estudar redes',
          status: 'CLOSED',
          closedAt: expect.any(Date),
          notificationSeenAt: expect.any(Date),
        }),
      }),
    );
  });

  it('dismisses unread concurso notifications via POST /api/concursos/notifications/dismiss', async () => {
    const fakeDb = makeFakeDb();
    const id = '00000000-0000-4000-8000-000000000002';
    fakeDb.concurso.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 3 });

    const singleRes = await request(buildApp(fakeDb))
      .post('/api/concursos/notifications/dismiss')
      .send({ ids: [id] });
    expect(singleRes.status).toBe(200);
    expect(singleRes.body).toEqual({ dismissedCount: 1 });
    expect(fakeDb.concurso.updateMany).toHaveBeenNthCalledWith(1, {
      where: {
        status: { in: ['OPEN', 'UPCOMING'] },
        isDismissed: false,
        notificationAt: { not: null },
        notificationSeenAt: null,
        id: { in: [id] },
      },
      data: { notificationSeenAt: expect.any(Date) },
    });

    const allRes = await request(buildApp(fakeDb))
      .post('/api/concursos/notifications/dismiss')
      .send({});
    expect(allRes.status).toBe(200);
    expect(allRes.body).toEqual({ dismissedCount: 3 });

    const invalidRes = await request(buildApp(fakeDb))
      .post('/api/concursos/notifications/dismiss')
      .send({ ids: ['not-a-uuid'] });
    expect(invalidRes.status).toBe(400);

    const emptyIdsRes = await request(buildApp(fakeDb))
      .post('/api/concursos/notifications/dismiss')
      .send({ ids: [] });
    expect(emptyIdsRes.status).toBe(400);
  });

  it('rejects empty PATCH body with 400', async () => {
    const fakeDb = makeFakeDb();
    const res = await request(buildApp(fakeDb))
      .patch('/api/concursos/00000000-0000-4000-8000-000000000001')
      .send({});
    expect(res.status).toBe(400);
  });

  it('returns recent runs with per-site sourceLogs from GET /api/concursos/runs', async () => {
    const fakeDb = makeFakeDb();
    fakeDb.concursoSearchRun.findMany.mockResolvedValueOnce([
      { id: 'run-1', status: 'SUCCESS', sourceLogs: [{ sourceKey: 'pci_sc', status: 'OK' }] },
    ]);

    const res = await request(buildApp(fakeDb)).get('/api/concursos/runs');
    expect(res.status).toBe(200);
    expect(res.body.runs).toHaveLength(1);
  });

  it('starts a manual search asynchronously with 202 Accepted and rejects concurrent triggers with 409', async () => {
    const fakeDb = makeFakeDb();
    const executeSearch = vi.fn().mockResolvedValue(undefined);
    const app = buildApp(fakeDb, executeSearch);

    fakeDb.concursoSearchRun.findFirst.mockResolvedValueOnce(null);
    fakeDb.concursoSearchRun.create.mockResolvedValueOnce({
      id: 'run-new',
      startedAt: new Date('2026-12-14T12:00:00Z'),
    });

    const accepted = await request(app).post('/api/concursos/runs');
    expect(accepted.status).toBe(202);
    expect(accepted.body.run.id).toBe('run-new');
    expect(executeSearch).toHaveBeenCalledOnce();

    fakeDb.concursoSearchRun.findFirst.mockResolvedValueOnce({ id: 'run-new' });
    const conflict = await request(app).post('/api/concursos/runs');
    expect(conflict.status).toBe(409);
    expect(conflict.body.activeRunId).toBe('run-new');
  });
});
