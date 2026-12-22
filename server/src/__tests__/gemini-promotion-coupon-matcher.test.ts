import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_GEMINI_FALLBACK_MODEL,
  DEFAULT_GEMINI_PRIMARY_MODEL,
  evaluateCouponWithKeywords,
  matchCouponsWithGemini,
} from '../services/promotions/gemini-promotion-coupon-matcher.js';
import type { PromotionCouponWatchInput, ScrapedCoupon } from '../services/promotions/promotion-coupon-types.js';

const sampleWatch: PromotionCouponWatchInput = {
  id: 'watch-1',
  name: 'Kindle Paperwhite 16GB',
  url: 'https://www.amazon.com.br/dp/B09TMN58KL',
  store: 'AMAZON_BR',
  targetPrice: 550,
  currentPrice: 600,
  notes: 'Preto',
};

const generalCoupon: ScrapedCoupon = {
  fingerprint: 'amazon:code:TECH10',
  storeKey: 'amazon',
  storeName: 'Amazon BR',
  source: 'MELHORES_CARTOES',
  sourceUrl: 'https://www.amazon.com.br/promo',
  code: 'TECH10',
  title: '10% OFF em eletrônicos no app Amazon',
  description: 'Válido para compras acima de R$ 300',
  categories: ['Eletrônicos'],
  coverage: 'by_category',
  discountType: 'PERCENTAGE',
  discountValue: 10,
  minSpend: 300,
  maxDiscount: null,
  expiresAt: null,
};

const unrelatedCoupon: ScrapedCoupon = {
  fingerprint: 'amazon:mc:1975',
  storeKey: 'amazon',
  storeName: 'Amazon BR',
  source: 'MELHORES_CARTOES',
  sourceUrl: 'https://www.amazon.com.br/nestle',
  code: null,
  title: '15% OFF em Nestlé',
  description: 'Categorias: Mercado',
  categories: ['Mercado'],
  coverage: 'by_category',
  discountType: 'PERCENTAGE',
  discountValue: 15,
  minSpend: null,
  maxDiscount: null,
  expiresAt: null,
};

describe('gemini-promotion-coupon-matcher', () => {
  it('filters unrelated verticals and min-spend mismatches in deterministic keyword fallback', () => {
    const kept = evaluateCouponWithKeywords(sampleWatch, generalCoupon);
    expect(kept.applicable).toBe(true);
    expect(kept.confidence).toBe('KEYWORD_ONLY');

    const rejected = evaluateCouponWithKeywords(sampleWatch, unrelatedCoupon);
    expect(rejected.applicable).toBe(false);

    const minSpendRejected = evaluateCouponWithKeywords(sampleWatch, {
      ...generalCoupon,
      minSpend: 1000,
    });
    expect(minSpendRejected.applicable).toBe(false);
  });

  it('uses Gemini JSON response when GEMINI_API_KEY is configured', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      decisions: [
                        {
                          fingerprint: 'amazon:code:TECH10',
                          applicable: true,
                          confidence: 'HIGH',
                          reason: 'Kindle é eletrônico; cupom exige uso no app Amazon.',
                        },
                        {
                          fingerprint: 'amazon:mc:1975',
                          applicable: false,
                          confidence: 'HIGH',
                          reason: 'Restrito a produtos Nestlé / mercado.',
                        },
                      ],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      ),
    );

    const result = await matchCouponsWithGemini(
      [{ watch: sampleWatch, coupons: [generalCoupon, unrelatedCoupon] }],
      {
        apiKey: 'test-gemini-key',
        fetchImpl: fetchImpl as unknown as typeof fetch,
        interBatchDelayMs: 0,
      },
    );

    expect(result.aiStatus).toBe('OK');
    expect(result.modelUsed).toBe(DEFAULT_GEMINI_PRIMARY_MODEL);
    expect(result.decisions).toHaveLength(2);
    expect(result.decisions[0]).toMatchObject({
      applicable: true,
      confidence: 'HIGH',
    });
    expect(result.decisions[1]).toMatchObject({
      applicable: false,
    });
  });

  it('switches to fallback model on PerDay 429 quota exhaustion', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: {
              message: 'Quota exceeded for requests per day',
              details: [
                {
                  '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
                  violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel' }],
                },
              ],
            },
          }),
          { status: 429 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        decisions: [
                          {
                            fingerprint: 'amazon:code:TECH10',
                            applicable: true,
                            confidence: 'MEDIUM',
                            reason: 'Possível cupom de eletrônicos.',
                          },
                        ],
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        ),
      );

    const result = await matchCouponsWithGemini(
      [{ watch: sampleWatch, coupons: [generalCoupon] }],
      {
        apiKey: 'test-gemini-key',
        fetchImpl: fetchImpl as unknown as typeof fetch,
        interBatchDelayMs: 0,
        sleepImpl: async () => undefined,
      },
    );

    expect(result.aiStatus).toBe('OK');
    expect(result.modelUsed).toBe(`${DEFAULT_GEMINI_PRIMARY_MODEL} -> ${DEFAULT_GEMINI_FALLBACK_MODEL}`);
    expect(result.limitations[0]).toContain(DEFAULT_GEMINI_FALLBACK_MODEL);
  });

  it('falls back to KEYWORD_ONLY when GEMINI_API_KEY is unset', async () => {
    const result = await matchCouponsWithGemini(
      [{ watch: sampleWatch, coupons: [generalCoupon, unrelatedCoupon] }],
      { apiKey: '' },
    );
    expect(result.aiStatus).toBe('SKIPPED');
    expect(result.decisions.filter((d) => d.applicable)).toHaveLength(1);
    expect(result.decisions[0]?.confidence).toBe('KEYWORD_ONLY');
  });
});
