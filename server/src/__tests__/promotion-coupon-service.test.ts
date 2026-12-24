import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '../generated/prisma/client.js';
import { createPromotionCouponService } from '../services/promotions/promotion-coupon-service.js';
import type { ScrapedCoupon } from '../services/promotions/promotion-coupon-types.js';

function makeWatchRow(overrides: Record<string, unknown> = {}) {
  const now = new Date('2026-12-20T12:00:00.000Z');
  return {
    id: 'watch-1',
    name: 'Kindle Paperwhite 16GB',
    url: 'https://www.amazon.com.br/dp/B09TMN58KL',
    store: 'AMAZON_BR',
    externalId: 'B09TMN58KL',
    targetPrice: { toNumber: () => 550 },
    currentPrice: { toNumber: () => 600 },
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
    },
    promotionCouponMatch: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      upsert: vi.fn(),
      updateMany: vi.fn(),
    },
  };
}

const sampleCoupon: ScrapedCoupon = {
  fingerprint: 'amazon:code:TECH10',
  storeKey: 'amazon',
  storeName: 'Amazon BR',
  source: 'MELHORES_CARTOES',
  sourceUrl: 'https://www.amazon.com.br/promo',
  code: 'TECH10',
  title: '10% OFF em eletrônicos',
  description: 'Mínimo R$ 300',
  categories: ['Eletrônicos'],
  coverage: 'by_category',
  discountType: 'PERCENTAGE',
  discountValue: 10,
  minSpend: 300,
  maxDiscount: null,
  expiresAt: null,
};

describe('promotion-coupon-service', () => {
  it('upserts plausible coupons, computes estimated price, and only deactivates clean sources', async () => {
    const fakeDb = makeFakeDb();
    const now = new Date('2026-12-20T12:15:00.000Z');
    fakeDb.promotionWatch.findMany.mockResolvedValueOnce([makeWatchRow()]);
    fakeDb.promotionCouponMatch.findUnique.mockResolvedValueOnce(null);
    fakeDb.promotionCouponMatch.upsert.mockResolvedValueOnce({});
    fakeDb.promotionCouponMatch.updateMany.mockResolvedValue({ count: 0 });
    fakeDb.promotionCouponMatch.findMany.mockResolvedValueOnce([
      {
        id: 'match-1',
        watchId: 'watch-1',
        fingerprint: 'amazon:code:TECH10',
        source: 'MELHORES_CARTOES',
        sourceUrl: 'https://www.amazon.com.br/promo',
        code: 'TECH10',
        title: '10% OFF em eletrônicos',
        description: 'Mínimo R$ 300',
        discountType: 'PERCENTAGE',
        discountValue: { toNumber: () => 10 },
        minSpend: { toNumber: () => 300 },
        maxDiscount: null,
        estimatedPrice: { toNumber: () => 540 },
        reachesTarget: true,
        confidence: 'HIGH',
        aiReason: 'Válido em eletrônicos; confirmar no checkout.',
        expiresAt: null,
        isActive: true,
        firstSeenAt: now,
        lastSeenAt: now,
        notifiedAt: null,
        createdAt: now,
        updatedAt: now,
      },
    ]);

    const service = createPromotionCouponService({
      db: fakeDb as unknown as PrismaClient,
      now: () => now,
      fetchCoupons: vi.fn().mockResolvedValue({
        coupons: [sampleCoupon],
        sourceLogs: [
          {
            source: 'MELHORES_CARTOES',
            target: 'https://www.melhorescartoes.com.br/cupom-desconto.html',
            storeKey: null,
            status: 'OK',
            couponsFound: 1,
            provider: 'direct',
            errorMessage: null,
          },
          {
            source: 'PELANDO',
            target: 'https://www.pelando.com.br/cupons-de-descontos/amazon',
            storeKey: 'amazon',
            status: 'BLOCKED',
            couponsFound: 0,
            provider: 'direct',
            errorMessage: 'Cloudflare challenge',
          },
        ],
      }),
      matchCoupons: vi.fn().mockResolvedValue({
        provider: 'gemini',
        modelUsed: 'gemini-3.5-flash-lite',
        aiStatus: 'OK',
        aiErrorMessage: null,
        limitations: [],
        decisions: [
          {
            watchId: 'watch-1',
            coupon: sampleCoupon,
            applicable: true,
            confidence: 'HIGH',
            aiReason: 'Válido em eletrônicos; confirmar no checkout.',
            discountType: 'PERCENTAGE',
            discountValue: 10,
            minSpend: 300,
            maxDiscount: null,
          },
        ],
      }),
    });

    const summary = await service.syncCouponsForActiveWatches();

    expect(summary.matchedCount).toBe(1);
    expect(summary.newMatchesCount).toBe(1);
    expect(summary.unnotifiedMatches).toHaveLength(1);
    expect(summary.unnotifiedMatches[0]?.coupon.estimatedPrice).toBe(540);
    expect(summary.unnotifiedMatches[0]?.coupon.reachesTarget).toBe(true);

    // Upsert computed estimatedPrice = 600 - 10% = 540 <= target 550
    expect(fakeDb.promotionCouponMatch.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          estimatedPrice: 540,
          reachesTarget: true,
          code: 'TECH10',
        }),
      }),
    );

    // Deactivation query only includes MELHORES_CARTOES (clean) and NOT PELANDO (blocked)
    expect(fakeDb.promotionCouponMatch.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          source: { in: ['MELHORES_CARTOES'] },
          fingerprint: { notIn: ['amazon:code:TECH10'] },
        }),
        data: { isActive: false },
      }),
    );
  });

  it('marks delivered coupon matches as notified', async () => {
    const fakeDb = makeFakeDb();
    const notifiedAt = new Date('2026-12-20T12:20:00.000Z');
    const service = createPromotionCouponService({ db: fakeDb as unknown as PrismaClient });

    await service.markCouponsNotified(['m-1', 'm-2'], notifiedAt);
    expect(fakeDb.promotionCouponMatch.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['m-1', 'm-2'] } },
      data: { notifiedAt },
    });
  });

  it('ignores LOW-confidence decisions and deactivates previously stored rejected coupons', async () => {
    const fakeDb = makeFakeDb();
    const now = new Date('2026-12-20T12:15:00.000Z');
    fakeDb.promotionWatch.findMany.mockResolvedValueOnce([makeWatchRow()]);
    fakeDb.promotionCouponMatch.updateMany.mockResolvedValue({ count: 1 });
    fakeDb.promotionCouponMatch.findMany.mockResolvedValueOnce([]);

    const service = createPromotionCouponService({
      db: fakeDb as unknown as PrismaClient,
      now: () => now,
      fetchCoupons: vi.fn().mockResolvedValue({
        coupons: [sampleCoupon],
        sourceLogs: [
          {
            source: 'MELHORES_CARTOES',
            target: 'https://www.melhorescartoes.com.br/cupom-desconto.html',
            storeKey: null,
            status: 'OK',
            couponsFound: 1,
            provider: 'direct',
            errorMessage: null,
          },
        ],
      }),
      matchCoupons: vi.fn().mockResolvedValue({
        provider: 'gemini',
        modelUsed: 'gemini-3.5-flash-lite',
        aiStatus: 'OK',
        aiErrorMessage: null,
        limitations: [],
        decisions: [
          {
            watchId: 'watch-1',
            coupon: sampleCoupon,
            applicable: true,
            confidence: 'LOW',
            aiReason: 'Baixa probabilidade de funcionar.',
            discountType: 'PERCENTAGE',
            discountValue: 10,
            minSpend: 300,
            maxDiscount: null,
          },
        ],
      }),
    });

    const summary = await service.syncCouponsForActiveWatches();

    expect(summary.matchedCount).toBe(0);
    expect(summary.newMatchesCount).toBe(0);
    expect(fakeDb.promotionCouponMatch.upsert).not.toHaveBeenCalled();
    expect(fakeDb.promotionCouponMatch.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          watchId: 'watch-1',
          isActive: true,
          fingerprint: { in: ['amazon:code:TECH10'] },
        }),
        data: { isActive: false },
      }),
    );
  });
});
