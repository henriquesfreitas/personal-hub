import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import type { AppPermission, PrismaClient } from '../generated/prisma/client.js';
import { errorHandler } from '../middleware/error-middleware.js';
import { createCorporateEventRouter } from '../routes/corporate-event-routes.js';
import { createInvestmentService } from '../services/investment-service.js';
import { validateUpdateCorporateEventMonitoringInput } from '../validators/investment-validator.js';
import { requirePermission } from '../middleware/permission-middleware.js';

function makeFakeDb() {
  return {
    corporateEvent: {
      findMany: vi.fn().mockResolvedValue([]),
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      update: vi.fn(),
    },
    corporateEventCheckRun: {
      findFirst: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({
        id: 'run-1',
        startedAt: new Date('2026-12-20T12:30:00.000Z'),
      }),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
  };
}

function buildApp(
  fakeDb: ReturnType<typeof makeFakeDb>,
  executeCheck = vi.fn().mockResolvedValue(undefined),
) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.adminId = req.header('x-admin-id') ?? 'admin-1';
    req.permissions = (req.header('x-permissions')?.split(',') ?? ['INVESTMENTS']) as AppPermission[];
    next();
  });
  app.use('/api/corporate-events', requirePermission('INVESTMENTS'), createCorporateEventRouter({ db: fakeDb as unknown as PrismaClient, executeCheck }));
  app.use(errorHandler);
  return app;
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.restoreAllMocks());

describe('corporate-event routes', () => {
  it('enforces INVESTMENTS permission and returns 403 otherwise', async () => {
    const fakeDb = makeFakeDb();
    const res = await request(buildApp(fakeDb))
      .get('/api/corporate-events')
      .set('x-permissions', 'BILLS_CONTROL,BUDGET');

    expect(res.status).toBe(403);
    expect(fakeDb.corporateEvent.findMany).not.toHaveBeenCalled();
  });

  it('returns 400 on invalid approve payload (e.g. BONUS order without attributed unit cost)', async () => {
    const fakeDb = makeFakeDb();
    const res = await request(buildApp(fakeDb))
      .post('/api/corporate-events/00000000-0000-4000-8000-000000000001/approve')
      .send({
        applyOrder: true,
        orderType: 'BONUS',
        orderQuantity: 10,
        orderPrice: 0,
        orderDate: '2026-12-15',
        adjustTargets: false,
        renameTicker: false,
        addComment: true,
        commentContent: 'Bonificação',
      });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Validation failed');
  });

  it('triggers a manual check run with 202 Accepted and returns 409 if one is already running', async () => {
    const fakeDb = makeFakeDb();
    const executeCheck = vi.fn().mockResolvedValue(undefined);
    const app = buildApp(fakeDb, executeCheck);

    const res = await request(app).post('/api/corporate-events/check');
    expect(res.status).toBe(202);
    expect(res.body.run.id).toBe('run-1');
    expect(executeCheck).toHaveBeenCalledTimes(1);

    fakeDb.corporateEventCheckRun.findFirst.mockResolvedValueOnce({ id: 'run-active' });
    const conflict = await request(app).post('/api/corporate-events/check');
    expect(conflict.status).toBe(409);
    expect(conflict.body.activeRunId).toBe('run-active');
  });

  it('validates and persists corporate-event monitoring toggle on active STOCK investments only', async () => {
    expect(validateUpdateCorporateEventMonitoringInput({ monitorCorporateEvents: true }).success).toBe(true);
    expect(validateUpdateCorporateEventMonitoringInput({ monitorCorporateEvents: 'yes' }).success).toBe(false);

    const stockRow = {
      id: 'inv-stock',
      ticker: 'WEGE3',
      type: 'STOCK',
      sector: 'Indústria',
      archivedAt: null,
      targetSellPrice: null,
      targetBuyPrice: null,
      targetBuyQuantity: null,
      targetSellQuantity: null,
      recommendation: null,
      currentValue: null,
      displayName: null,
      fixedIncomeType: null,
      treasuryProductId: null,
      treasuryProduct: null,
      monitorCorporateEvents: false,
      createdAt: new Date('2026-01-01T00:00:00Z'),
      updatedAt: new Date('2026-01-01T00:00:00Z'),
    };

    const fakeInvestmentDb = {
      investment: {
        findUnique: vi
          .fn()
          .mockResolvedValueOnce(stockRow)
          .mockResolvedValueOnce({ ...stockRow, type: 'TREASURY' })
          .mockResolvedValueOnce({ ...stockRow, archivedAt: new Date() }),
        update: vi.fn().mockResolvedValueOnce({ ...stockRow, monitorCorporateEvents: true }),
      },
    } as unknown as PrismaClient;

    const service = createInvestmentService(fakeInvestmentDb);
    const updated = await service.updateCorporateEventMonitoring('inv-stock', {
      monitorCorporateEvents: true,
    });
    expect(updated.monitorCorporateEvents).toBe(true);

    await expect(
      service.updateCorporateEventMonitoring('inv-stock', { monitorCorporateEvents: true }),
    ).rejects.toThrow('only available for stock');

    await expect(
      service.updateCorporateEventMonitoring('inv-stock', { monitorCorporateEvents: true }),
    ).rejects.toThrow('already archived');
  });
});
