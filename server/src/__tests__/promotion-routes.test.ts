import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import type { AppPermission, PrismaClient } from '../generated/prisma/client.js';
import { errorHandler } from '../middleware/error-middleware.js';
import { requirePermission } from '../middleware/permission-middleware.js';
import { createPromotionRouter } from '../routes/promotion-routes.js';
import type { PromotionCouponService } from '../services/promotions/promotion-coupon-service.js';
import { createPromotionService } from '../services/promotions/promotion-service.js';

function makeWatchRow(overrides: Record<string, unknown> = {}) {
  const now = new Date('2026-12-13T12:00:00.000Z');
  return {
    id: 'watch-1',
    name: 'Kindle Paperwhite',
    url: 'https://www.amazon.com.br/dp/B09TMN58KL',
    store: 'AMAZON_BR',
    externalId: 'B09TMN58KL',
    targetPrice: { toNumber: () => 600 },
    currentPrice: { toNumber: () => 580 },
    lowestPrice: { toNumber: () => 580 },
    lowestPriceAt: now,
    lastCheckedAt: now,
    lastFetchStatus: 'OK',
    lastFetchProvider: 'direct',
    lastFetchError: null,
    lastAlertedPrice: null,
    lastAlertedAt: null,
    notes: null,
    status: 'ACTIVE',
    boughtAt: null,
    boughtPrice: null,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeFakeDb() {
  return {
    promotionWatch: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    promotionPriceCheck: {
      findMany: vi.fn(),
      create: vi.fn(),
    },
    $transaction: vi.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
  };
}

function buildApp(
  fakeDb: ReturnType<typeof makeFakeDb>,
  fetchPrice = vi.fn().mockResolvedValue({
    status: 'OK',
    price: 580,
    provider: 'direct',
    errorMessage: null,
  }),
  couponService?: PromotionCouponService,
) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.adminId = 'admin-1';
    req.permissions = (req.header('x-permissions')?.split(',') ?? ['PROMOTIONS']) as AppPermission[];
    next();
  });
  const service = createPromotionService({
    db: fakeDb as unknown as PrismaClient,
    fetchPrice,
    delayMs: 0,
  });
  app.use('/api/promotions', requirePermission('PROMOTIONS'), createPromotionRouter(service, couponService));
  app.use(errorHandler);
  return app;
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.restoreAllMocks());

describe('promotion routes', () => {
  it('rejects requests without PROMOTIONS permission with 403', async () => {
    const fakeDb = makeFakeDb();
    const res = await request(buildApp(fakeDb))
      .get('/api/promotions')
      .set('x-permissions', 'INVESTMENTS,BILLS_CONTROL,BUDGET,ADMIN');

    expect(res.status).toBe(403);
    expect(fakeDb.promotionWatch.findMany).not.toHaveBeenCalled();
  });

  it('lists promotion watches with computed isTargetReached and omits LOW-confidence coupons', async () => {
    const fakeDb = makeFakeDb();
    const now = new Date('2026-12-13T12:00:00.000Z');
    fakeDb.promotionWatch.findMany.mockResolvedValueOnce([
      makeWatchRow({
        coupons: [
          {
            id: 'c-high',
            watchId: 'watch-1',
            fingerprint: 'amazon:code:TECH10',
            source: 'MELHORES_CARTOES',
            sourceUrl: 'https://www.amazon.com.br/promo',
            code: 'TECH10',
            title: '10% OFF em eletrônicos',
            description: null,
            discountType: 'PERCENTAGE',
            discountValue: { toNumber: () => 10 },
            minSpend: null,
            maxDiscount: null,
            estimatedPrice: { toNumber: () => 522 },
            reachesTarget: true,
            confidence: 'HIGH',
            aiReason: 'Válido em eletrônicos.',
            expiresAt: null,
            isActive: true,
            firstSeenAt: now,
            lastSeenAt: now,
            notifiedAt: null,
            createdAt: now,
            updatedAt: now,
          },
          {
            id: 'c-low',
            watchId: 'watch-1',
            fingerprint: 'amazon:code:DOUBTFUL',
            source: 'MELHORES_CARTOES',
            sourceUrl: 'https://www.amazon.com.br/promo',
            code: 'DOUBTFUL',
            title: '20% OFF selecionados',
            description: null,
            discountType: 'PERCENTAGE',
            discountValue: { toNumber: () => 20 },
            minSpend: null,
            maxDiscount: null,
            estimatedPrice: { toNumber: () => 464 },
            reachesTarget: true,
            confidence: 'LOW',
            aiReason: 'Baixa chance.',
            expiresAt: null,
            isActive: true,
            firstSeenAt: now,
            lastSeenAt: now,
            notifiedAt: null,
            createdAt: now,
            updatedAt: now,
          },
        ],
      }),
    ]);

    const res = await request(buildApp(fakeDb)).get('/api/promotions');
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].isTargetReached).toBe(true);
    expect(res.body[0].currentPrice).toBe(580);
    expect(res.body[0].coupons).toHaveLength(1);
    expect(res.body[0].coupons[0].code).toBe('TECH10');
  });

  it('validates input and rejects private URLs on POST /api/promotions', async () => {
    const fakeDb = makeFakeDb();
    const res = await request(buildApp(fakeDb)).post('/api/promotions').send({
      name: 'Bad item',
      url: 'http://127.0.0.1:8080/internal',
      targetPrice: 100,
    });
    expect(res.status).toBe(400);
    expect(fakeDb.promotionWatch.create).not.toHaveBeenCalled();
  });

  it('creates a watch and skips immediate check when checkImmediately=false', async () => {
    const fakeDb = makeFakeDb();
    fakeDb.promotionWatch.create.mockResolvedValueOnce(
      makeWatchRow({ currentPrice: null, lastFetchStatus: 'NEVER_CHECKED' }),
    );

    const res = await request(buildApp(fakeDb)).post('/api/promotions').send({
      name: 'Kindle Paperwhite',
      url: 'https://www.amazon.com.br/dp/B09TMN58KL',
      targetPrice: 600,
      checkImmediately: false,
    });

    expect(res.status).toBe(201);
    expect(res.body.store).toBe('AMAZON_BR');
    expect(res.body.externalId).toBe('B09TMN58KL');
  });

  it('runs on-demand price check via POST /api/promotions/:id/check', async () => {
    const watchId = '00000000-0000-4000-8000-000000000001';
    const fakeDb = makeFakeDb();
    const now = new Date('2026-12-13T12:00:00.000Z');
    fakeDb.promotionWatch.findUnique.mockResolvedValueOnce(makeWatchRow({ id: watchId, currentPrice: null }));
    fakeDb.promotionPriceCheck.create.mockResolvedValueOnce({
      id: 'chk-1',
      watchId,
      price: { toNumber: () => 580 },
      status: 'OK',
      provider: 'direct',
      errorMessage: null,
      checkedAt: now,
    });
    fakeDb.promotionWatch.update.mockResolvedValueOnce(makeWatchRow({ id: watchId }));

    const res = await request(buildApp(fakeDb)).post(`/api/promotions/${watchId}/check`);
    expect(res.status).toBe(200);
    expect(res.body.watch.currentPrice).toBe(580);
    expect(res.body.check.status).toBe('OK');
  });

  it('marks an item as bought via POST /api/promotions/:id/bought', async () => {
    const watchId = '00000000-0000-4000-8000-000000000001';
    const fakeDb = makeFakeDb();
    fakeDb.promotionWatch.findUnique.mockResolvedValueOnce(makeWatchRow({ id: watchId }));
    fakeDb.promotionWatch.update.mockResolvedValueOnce(
      makeWatchRow({
        id: watchId,
        status: 'BOUGHT',
        boughtPrice: { toNumber: () => 550 },
        boughtAt: new Date('2026-12-13T15:00:00.000Z'),
      }),
    );

    const res = await request(buildApp(fakeDb))
      .post(`/api/promotions/${watchId}/bought`)
      .send({ boughtPrice: 550 });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('BOUGHT');
    expect(res.body.boughtPrice).toBe(550);
  });

  it('returns 404 when deleting a non-existent watch', async () => {
    const fakeDb = makeFakeDb();
    fakeDb.promotionWatch.findUnique.mockResolvedValueOnce(null);

    const res = await request(buildApp(fakeDb)).delete('/api/promotions/00000000-0000-4000-8000-000000000099');
    expect(res.status).toBe(404);
  });

  it('runs on-demand coupon check via POST /api/promotions/check-coupons', async () => {
    const fakeDb = makeFakeDb();
    fakeDb.promotionWatch.findMany.mockResolvedValueOnce([makeWatchRow()]);

    const couponService: PromotionCouponService = {
      syncCouponsForActiveWatches: vi.fn().mockResolvedValue({
        checkedSources: 2,
        couponsFound: 10,
        matchedCount: 1,
        newMatchesCount: 1,
        aiStatus: 'OK',
        aiModel: 'gemini-3.5-flash-lite',
        limitations: [],
        sourceLogs: [],
        unnotifiedMatches: [],
      }),
      markCouponsNotified: vi.fn().mockResolvedValue(undefined),
      syncOnPageCouponForWatch: vi.fn().mockResolvedValue(undefined),
    };

    const res = await request(buildApp(fakeDb, undefined, couponService)).post(
      '/api/promotions/check-coupons',
    );
    expect(res.status).toBe(200);
    expect(res.body.matchedCount).toBe(1);
    expect(res.body.couponsFound).toBe(10);
    expect(res.body.watches).toHaveLength(1);
  });

  it('updates, archives, restores, fetches history, and deletes a watch across its lifecycle', async () => {
    const watchId = '00000000-0000-4000-8000-000000000001';
    const now = new Date('2026-12-13T12:00:00.000Z');
    const fakeDb = makeFakeDb();
    const app = buildApp(fakeDb);

    // GET /:id/history validates limit bounds
    const badLimit = await request(app).get(`/api/promotions/${watchId}/history?limit=999`);
    expect(badLimit.status).toBe(400);

    fakeDb.promotionWatch.findUnique.mockResolvedValueOnce({ id: watchId });
    fakeDb.promotionPriceCheck.findMany.mockResolvedValueOnce([
      {
        id: 'chk-1',
        watchId,
        price: { toNumber: () => 580 },
        status: 'OK',
        provider: 'direct',
        errorMessage: null,
        checkedAt: now,
      },
    ]);
    const histRes = await request(app).get(`/api/promotions/${watchId}/history?limit=10`);
    expect(histRes.status).toBe(200);
    expect(histRes.body).toHaveLength(1);

    // PUT /:id resets lastAlertedPrice when targetPrice changes
    fakeDb.promotionWatch.findUnique.mockResolvedValueOnce(
      makeWatchRow({ id: watchId, lastAlertedPrice: { toNumber: () => 580 } }),
    );
    fakeDb.promotionWatch.update.mockResolvedValueOnce(
      makeWatchRow({ id: watchId, targetPrice: { toNumber: () => 500 }, lastAlertedPrice: null }),
    );
    const updateRes = await request(app).put(`/api/promotions/${watchId}`).send({
      name: 'Kindle Paperwhite',
      url: 'https://www.amazon.com.br/dp/B09TMN58KL',
      targetPrice: 500,
    });
    expect(updateRes.status).toBe(200);
    expect(fakeDb.promotionWatch.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ lastAlertedPrice: null }),
      }),
    );

    // POST /:id/archive
    fakeDb.promotionWatch.findUnique.mockResolvedValueOnce(makeWatchRow({ id: watchId }));
    fakeDb.promotionWatch.update.mockResolvedValueOnce(
      makeWatchRow({ id: watchId, status: 'ARCHIVED', archivedAt: now }),
    );
    const archiveRes = await request(app).post(`/api/promotions/${watchId}/archive`);
    expect(archiveRes.status).toBe(200);
    expect(archiveRes.body.status).toBe('ARCHIVED');

    // POST /:id/check rejects non-active watch
    fakeDb.promotionWatch.findUnique.mockResolvedValueOnce(
      makeWatchRow({ id: watchId, status: 'ARCHIVED' }),
    );
    const checkArchivedRes = await request(app).post(`/api/promotions/${watchId}/check`);
    expect(checkArchivedRes.status).toBe(400);

    // POST /:id/restore
    fakeDb.promotionWatch.findUnique.mockResolvedValueOnce(
      makeWatchRow({ id: watchId, status: 'ARCHIVED' }),
    );
    fakeDb.promotionWatch.update.mockResolvedValueOnce(
      makeWatchRow({ id: watchId, status: 'ACTIVE', archivedAt: null }),
    );
    const restoreRes = await request(app).post(`/api/promotions/${watchId}/restore`);
    expect(restoreRes.status).toBe(200);
    expect(restoreRes.body.status).toBe('ACTIVE');

    // DELETE /:id
    fakeDb.promotionWatch.findUnique.mockResolvedValueOnce({ id: watchId });
    fakeDb.promotionWatch.delete.mockResolvedValueOnce({ id: watchId });
    const deleteRes = await request(app).delete(`/api/promotions/${watchId}`);
    expect(deleteRes.status).toBe(204);
  });

  it('checks all active watches via POST /api/promotions/check-all and guards against concurrent runs', async () => {
    const watchId = '00000000-0000-4000-8000-000000000001';
    const now = new Date('2026-12-13T12:00:00.000Z');
    const fakeDb = makeFakeDb();
    let releaseFetch!: () => void;
    const fetchPrice = vi.fn(
      () =>
        new Promise<{ status: 'OK'; price: number; provider: string; errorMessage: null }>(
          (resolve) => {
            releaseFetch = () =>
              resolve({ status: 'OK', price: 540, provider: 'direct', errorMessage: null });
          },
        ),
    );
    fakeDb.promotionWatch.findMany.mockResolvedValue([makeWatchRow({ id: watchId })]);
    fakeDb.promotionPriceCheck.create.mockResolvedValue({
      id: 'chk-1',
      watchId,
      price: { toNumber: () => 540 },
      status: 'OK',
      provider: 'direct',
      errorMessage: null,
      checkedAt: now,
    });
    fakeDb.promotionWatch.update.mockResolvedValue(
      makeWatchRow({ id: watchId, currentPrice: { toNumber: () => 540 } }),
    );

    const app = buildApp(fakeDb, fetchPrice);
    const firstReq = request(app).post('/api/promotions/check-all').then((r) => r);
    // Wait until fetchPrice is invoked so batchCheckRunning is definitely acquired
    await vi.waitFor(() => expect(fetchPrice).toHaveBeenCalledTimes(1));
    const secondRes = await request(app).post('/api/promotions/check-all');
    expect(secondRes.status).toBe(409);

    releaseFetch();
    const firstRes = await firstReq;
    expect(firstRes.status).toBe(200);
    expect(firstRes.body.checkedCount).toBe(1);
    expect(firstRes.body.watches[0].currentPrice).toBe(540);
  });
});
