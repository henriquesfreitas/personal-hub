import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '../generated/prisma/client.js';
import {
  buildPromotionAlertText,
  buildPromotionJobFailureText,
  buildPromotionStdoutSummary,
  runPromotionPriceAlertsJob,
} from '../jobs/promotion-price-alerts.js';
import { TELEGRAM_SAFE_CHUNK_LIMIT } from '../lib/notifications.js';
import type { PromotionCouponService } from '../services/promotions/promotion-coupon-service.js';
import {
  createPromotionService,
  type PromotionService,
  type PromotionWatchDto,
} from '../services/promotions/promotion-service.js';

function makeWatchDto(overrides: Partial<PromotionWatchDto> = {}): PromotionWatchDto {
  return {
    id: 'w-1',
    name: 'Kindle Paperwhite',
    url: 'https://www.amazon.com.br/dp/B09TMN58KL',
    store: 'AMAZON_BR',
    externalId: 'B09TMN58KL',
    targetPrice: 600,
    currentPrice: 549.9,
    lowestPrice: 549.9,
    lowestPriceAt: '2026-12-13T12:00:00.000Z',
    lastCheckedAt: '2026-12-13T12:00:00.000Z',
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
    createdAt: '2026-12-13T10:00:00.000Z',
    updatedAt: '2026-12-13T12:00:00.000Z',
    isTargetReached: true,
    coupons: [],
    ...overrides,
  };
}

function makeMockService(overrides: Partial<PromotionService> = {}): PromotionService {
  return {
    listWatches: vi.fn().mockResolvedValue([]),
    getWatchHistory: vi.fn().mockResolvedValue([]),
    createWatch: vi.fn(),
    updateWatch: vi.fn(),
    checkWatch: vi.fn(),
    checkAllActiveWatches: vi.fn().mockResolvedValue([]),
    getLatestAlertedAt: vi.fn().mockResolvedValue(null),
    recordAlertsDelivered: vi.fn().mockResolvedValue(undefined),
    markBought: vi.fn(),
    archiveWatch: vi.fn(),
    restoreWatch: vi.fn(),
    deleteWatch: vi.fn(),
    ...overrides,
  };
}

describe('promotion-price-alerts job', () => {
  it('formats Telegram alerts and stdout summaries with only product name, target price, and reached price', () => {
    const watch = makeWatchDto({
      coupons: [
        {
          id: 'match-1',
          watchId: 'w-1',
          fingerprint: 'amazon:code:TECH10',
          source: 'MELHORES_CARTOES',
          sourceUrl: 'https://www.amazon.com.br/promo',
          code: 'TECH10',
          title: '10% OFF',
          description: null,
          discountType: 'PERCENTAGE',
          discountValue: 10,
          minSpend: null,
          maxDiscount: null,
          estimatedPrice: 495,
          reachesTarget: true,
          confidence: 'HIGH',
          aiReason: 'Válido em eletrônicos.',
          expiresAt: null,
          isActive: true,
          firstSeenAt: '2026-12-13T12:00:00.000Z',
          lastSeenAt: '2026-12-13T12:00:00.000Z',
          notifiedAt: null,
        },
      ],
    });
    const aboveTargetWatch = makeWatchDto({
      id: 'w-2',
      name: 'Echo Dot',
      store: 'MAGALU',
      url: 'https://www.magazineluiza.com.br/echo-dot/p/12345/',
      targetPrice: 200,
      currentPrice: 250,
      lastFetchStatus: 'BLOCKED',
      lastFetchError: 'Access blocked by anti-bot challenge',
      isTargetReached: false,
    });
    const boughtWatch = makeWatchDto({
      id: 'w-3',
      name: 'Already Bought Item',
      status: 'BOUGHT',
      isTargetReached: false,
    });

    const fixedNow = new Date('2026-12-13T12:15:00.000Z');
    const alertText = buildPromotionAlertText([{ watch, reason: 'FIRST_DROP' }], fixedNow);
    expect(alertText).toContain('Finance Manager — promotions summary');
    expect(alertText).toMatch(/• Kindle Paperwhite — Target: R\$\s*600,00 \| Reached: R\$\s*549,90/);
    expect(alertText).not.toContain('Amazon BR');
    expect(alertText).not.toContain('https://');
    expect(alertText).not.toContain('Target price reached!');
    expect(alertText).not.toContain('TECH10');

    const stdout = buildPromotionStdoutSummary([watch, aboveTargetWatch, boughtWatch], fixedNow);
    expect(stdout).toContain('Finance Manager — promotions summary');
    expect(stdout).toMatch(/• Kindle Paperwhite — Target: R\$\s*600,00 \| Reached: R\$\s*549,90/);
    expect(stdout).not.toContain('Echo Dot');
    expect(stdout).not.toContain('Already Bought Item');
    expect(stdout).not.toContain('Amazon BR');
    expect(stdout).not.toContain('https://');
    expect(stdout).not.toContain('TECH10');
    expect(stdout).not.toContain('BLOCKED');

    const noneReachedStdout = buildPromotionStdoutSummary([aboveTargetWatch], fixedNow);
    expect(noneReachedStdout).toContain('No promotion targets currently reached.');

    const emptyStdout = buildPromotionStdoutSummary([boughtWatch], fixedNow);
    expect(emptyStdout).toBe('No active promotion watches configured.');

    const failureText = buildPromotionJobFailureText(new Error('Database connection lost'), fixedNow);
    expect(failureText).toContain('promotion check job failed');
    expect(failureText).toContain('Database connection lost');
  });

  it('truncates long promotion summaries so Telegram always receives a single message', () => {
    const manyAlerts = Array.from({ length: 80 }, (_, idx) => ({
      watch: makeWatchDto({
        id: `w-${String(idx + 1)}`,
        name: `Product Number ${String(idx + 1)} With A Long Descriptive Title For Testing Single Message Cap`,
        targetPrice: 1000,
        currentPrice: 899.9,
      }),
      reason: 'FIRST_DROP' as const,
    }));

    const alertText = buildPromotionAlertText(manyAlerts, new Date('2026-12-13T12:15:00.000Z'));
    expect(alertText.length).toBeLessThanOrEqual(TELEGRAM_SAFE_CHUNK_LIMIT);
    expect(alertText).toMatch(/… and \d+ more$/);

    const stdout = buildPromotionStdoutSummary(
      manyAlerts.map((entry) => entry.watch),
      new Date('2026-12-13T12:15:00.000Z'),
    );
    expect(stdout.length).toBeLessThanOrEqual(TELEGRAM_SAFE_CHUNK_LIMIT);
    expect(stdout).toMatch(/… and \d+ more$/);
  });

  it('supports --stdout mode without mutating alert state or sending notifications', async () => {
    const service = makeMockService({
      listWatches: vi.fn().mockResolvedValue([makeWatchDto()]),
    });
    const fetchFn = vi.fn();

    const summary = await runPromotionPriceAlertsJob({
      printOnly: true,
      service,
      fetchFn: fetchFn as unknown as typeof fetch,
      log: () => undefined,
    });

    expect(summary.delivery).toBe('stdout');
    expect(summary.stdoutText).toContain('Kindle Paperwhite');
    expect(summary.stdoutText).not.toContain('https://');
    expect(service.checkAllActiveWatches).not.toHaveBeenCalled();
    expect(service.recordAlertsDelivered).not.toHaveBeenCalled();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('sends a single Telegram summary and persists lastAlertedPrice/lastAlertedAt only after delivery succeeds', async () => {
    const watch = makeWatchDto();
    const fixedNow = new Date('2026-12-13T12:15:00.000Z');
    const service = makeMockService({
      checkAllActiveWatches: vi.fn().mockResolvedValue([
        {
          watch,
          check: {
            id: 'c-1',
            watchId: watch.id,
            price: 549.9,
            status: 'OK',
            provider: 'direct',
            errorMessage: null,
            checkedAt: fixedNow.toISOString(),
          },
          alertEvaluation: {
            shouldAlert: true,
            reason: 'FIRST_DROP',
            nextLastAlertedPrice: 549.9,
            shouldResetAlertState: false,
          },
        },
      ]),
    });
    const fetchFn = vi.fn().mockResolvedValue(new Response('{"ok":true}', { status: 200 }));

    const summary = await runPromotionPriceAlertsJob({
      service,
      env: { TELEGRAM_BOT_TOKEN: 'bot-token', TELEGRAM_CHAT_ID: '12345' },
      fetchFn: fetchFn as unknown as typeof fetch,
      now: () => fixedNow,
      log: () => undefined,
    });

    expect(summary.delivery).toBe('telegram');
    expect(summary.alertedCount).toBe(1);
    expect(fetchFn).toHaveBeenCalledOnce();
    const requestInit = fetchFn.mock.calls[0]?.[1] as { body: string };
    const body = JSON.parse(requestInit.body) as { text: string };
    expect(body.text).toMatch(/• Kindle Paperwhite — Target: R\$\s*600,00 \| Reached: R\$\s*549,90/);
    expect(body.text).not.toContain('Amazon BR');
    expect(body.text).not.toContain('https://');
    expect(service.recordAlertsDelivered).toHaveBeenCalledWith(
      [{ watchId: 'w-1', price: 549.9 }],
      fixedNow,
    );
  });

  it('suppresses a second Telegram message on the same Brasília day and allows sending on the next day', async () => {
    const watch = makeWatchDto({ id: 'w-2', name: 'Monitor 4K', targetPrice: 1500, currentPrice: 1399 });
    const makeCheckResult = () => [
      {
        watch,
        check: {
          id: 'c-2',
          watchId: watch.id,
          price: 1399,
          status: 'OK' as const,
          provider: 'direct',
          errorMessage: null,
          checkedAt: '2026-12-29T02:30:00.000Z',
        },
        alertEvaluation: {
          shouldAlert: true,
          reason: 'FIRST_DROP' as const,
          nextLastAlertedPrice: 1399,
          shouldResetAlertState: false,
        },
      },
    ];

    // 2026-12-28T23:30:00Z = 20:30 BRT on Dec 28; 2026-12-29T02:30:00Z = 23:30 BRT still Dec 28
    const sameDayService = makeMockService({
      checkAllActiveWatches: vi.fn().mockResolvedValue(makeCheckResult()),
      getLatestAlertedAt: vi.fn().mockResolvedValue(new Date('2026-12-28T23:30:00.000Z')),
    });
    const fetchFn = vi.fn().mockResolvedValue(new Response('{"ok":true}', { status: 200 }));

    const sameDaySummary = await runPromotionPriceAlertsJob({
      service: sameDayService,
      env: { TELEGRAM_BOT_TOKEN: 'bot-token', TELEGRAM_CHAT_ID: '12345' },
      fetchFn: fetchFn as unknown as typeof fetch,
      now: () => new Date('2026-12-29T02:30:00.000Z'),
      log: () => undefined,
    });

    expect(sameDaySummary.delivery).toBe('none');
    expect(sameDaySummary.alertedCount).toBe(0);
    expect(sameDaySummary.suppressedByDailyLimit).toBe(true);
    expect(fetchFn).not.toHaveBeenCalled();
    expect(sameDayService.recordAlertsDelivered).not.toHaveBeenCalled();

    // 2026-12-29T03:05:00Z = 00:05 BRT on Dec 29 (new Brasília calendar day)
    const nextDayNow = new Date('2026-12-29T03:05:00.000Z');
    const nextDayService = makeMockService({
      checkAllActiveWatches: vi.fn().mockResolvedValue(makeCheckResult()),
      getLatestAlertedAt: vi.fn().mockResolvedValue(new Date('2026-12-28T23:30:00.000Z')),
    });

    const nextDaySummary = await runPromotionPriceAlertsJob({
      service: nextDayService,
      env: { TELEGRAM_BOT_TOKEN: 'bot-token', TELEGRAM_CHAT_ID: '12345' },
      fetchFn: fetchFn as unknown as typeof fetch,
      now: () => nextDayNow,
      log: () => undefined,
    });

    expect(nextDaySummary.delivery).toBe('telegram');
    expect(nextDaySummary.alertedCount).toBe(1);
    expect(fetchFn).toHaveBeenCalledOnce();
    expect(nextDayService.recordAlertsDelivered).toHaveBeenCalledWith(
      [{ watchId: 'w-2', price: 1399 }],
      nextDayNow,
    );
  });

  it('falls back to Resend email when Telegram fails', async () => {
    const watch = makeWatchDto();
    const service = makeMockService({
      checkAllActiveWatches: vi.fn().mockResolvedValue([
        {
          watch,
          check: {
            id: 'c-1',
            watchId: watch.id,
            price: 549.9,
            status: 'OK',
            provider: 'direct',
            errorMessage: null,
            checkedAt: '2026-12-13T12:00:00.000Z',
          },
          alertEvaluation: {
            shouldAlert: true,
            reason: 'LOWER_PRICE',
            nextLastAlertedPrice: 549.9,
            shouldResetAlertState: false,
          },
        },
      ]),
    });
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(new Response('Unauthorized', { status: 401 }))
      .mockResolvedValueOnce(new Response('{"id":"email-1"}', { status: 200 }));

    const summary = await runPromotionPriceAlertsJob({
      service,
      env: {
        TELEGRAM_BOT_TOKEN: 'bot-token',
        TELEGRAM_CHAT_ID: '12345',
        BACKUP_NOTIFY_EMAIL: 'user@example.com',
        BACKUP_FROM_EMAIL: 'alerts@example.com',
        RESEND_API_KEY: 're_test',
      },
      fetchFn: fetchFn as unknown as typeof fetch,
      log: () => undefined,
    });

    expect(summary.delivery).toBe('email-fallback');
    expect(service.recordAlertsDelivered).toHaveBeenCalledOnce();
    const emailInit = fetchFn.mock.calls[1]?.[1] as { body: string };
    const emailBody = JSON.parse(emailInit.body) as { subject: string; html: string };
    expect(emailBody.subject).toContain('Promotions summary');
    expect(emailBody.html).toContain('Kindle Paperwhite');
    expect(emailBody.html).toContain('Target');
    expect(emailBody.html).toContain('Reached');
  });

  it('does not persist lastAlertedPrice if both Telegram and email fail', async () => {
    const watch = makeWatchDto();
    const service = makeMockService({
      checkAllActiveWatches: vi.fn().mockResolvedValue([
        {
          watch,
          check: {
            id: 'c-1',
            watchId: watch.id,
            price: 549.9,
            status: 'OK',
            provider: 'direct',
            errorMessage: null,
            checkedAt: '2026-12-13T12:00:00.000Z',
          },
          alertEvaluation: {
            shouldAlert: true,
            reason: 'FIRST_DROP',
            nextLastAlertedPrice: 549.9,
            shouldResetAlertState: false,
          },
        },
      ]),
    });
    const fetchFn = vi.fn().mockResolvedValue(new Response('Error', { status: 500 }));

    await expect(
      runPromotionPriceAlertsJob({
        service,
        env: {
          TELEGRAM_BOT_TOKEN: 'bot-token',
          TELEGRAM_CHAT_ID: '12345',
          BACKUP_NOTIFY_EMAIL: 'user@example.com',
          BACKUP_FROM_EMAIL: 'alerts@example.com',
          RESEND_API_KEY: 're_test',
        },
        fetchFn: fetchFn as unknown as typeof fetch,
        log: () => undefined,
      }),
    ).rejects.toThrow();

    expect(service.recordAlertsDelivered).not.toHaveBeenCalled();
  });

  it('stays silent when checks only have BLOCKED, ERROR, OUT_OF_STOCK, or new coupons without a reached target', async () => {
    const blockedWatch = makeWatchDto({
      id: 'w-2',
      name: 'Echo Dot',
      store: 'MAGALU',
      url: 'https://www.magazineluiza.com.br/echo-dot/p/12345/',
      currentPrice: null,
      lastFetchStatus: 'BLOCKED',
      lastFetchError: 'Access blocked by anti-bot protection',
      isTargetReached: false,
    });
    const erroredWatch = makeWatchDto({
      id: 'w-3',
      name: 'Monitor 4K',
      store: 'OTHER',
      url: 'https://store.example.com/monitor',
      currentPrice: null,
      lastFetchStatus: 'ERROR',
      lastFetchError: 'Request timed out',
      isTargetReached: false,
    });
    const aboveTargetWatch = makeWatchDto({
      id: 'w-4',
      currentPrice: 650,
      targetPrice: 600,
      isTargetReached: false,
    });
    const service = makeMockService({
      checkAllActiveWatches: vi.fn().mockResolvedValue([
        {
          watch: blockedWatch,
          check: {
            id: 'c-2',
            watchId: blockedWatch.id,
            price: null,
            status: 'BLOCKED',
            provider: 'direct',
            errorMessage: 'Access blocked by anti-bot protection',
            checkedAt: '2026-12-13T12:00:00.000Z',
          },
          alertEvaluation: {
            shouldAlert: false,
            reason: 'NONE',
            nextLastAlertedPrice: null,
            shouldResetAlertState: false,
          },
        },
        {
          watch: erroredWatch,
          check: {
            id: 'c-3',
            watchId: erroredWatch.id,
            price: null,
            status: 'ERROR',
            provider: 'direct',
            errorMessage: 'Request timed out',
            checkedAt: '2026-12-13T12:00:00.000Z',
          },
          alertEvaluation: {
            shouldAlert: false,
            reason: 'NONE',
            nextLastAlertedPrice: null,
            shouldResetAlertState: false,
          },
        },
        {
          watch: aboveTargetWatch,
          check: {
            id: 'c-4',
            watchId: aboveTargetWatch.id,
            price: 650,
            status: 'OK',
            provider: 'direct',
            errorMessage: null,
            checkedAt: '2026-12-13T12:00:00.000Z',
          },
          alertEvaluation: {
            shouldAlert: false,
            reason: 'NONE',
            nextLastAlertedPrice: null,
            shouldResetAlertState: false,
          },
        },
      ]),
    });

    const couponService: PromotionCouponService = {
      syncCouponsForActiveWatches: vi.fn().mockResolvedValue({
        checkedSources: 2,
        couponsFound: 5,
        matchedCount: 1,
        newMatchesCount: 1,
        aiStatus: 'OK',
        aiModel: 'gemini-3.5-flash-lite',
        limitations: [],
        sourceLogs: [
          {
            source: 'PELANDO',
            target: 'amazon-br',
            storeKey: 'amazon',
            status: 'BLOCKED',
            couponsFound: 0,
            provider: 'direct',
            errorMessage: 'WAF challenge',
          },
        ],
        unnotifiedMatches: [
          {
            watchId: aboveTargetWatch.id,
            watchName: aboveTargetWatch.name,
            watchStore: aboveTargetWatch.store,
            watchUrl: aboveTargetWatch.url,
            watchCurrentPrice: 650,
            watchTargetPrice: 600,
            coupon: {
              id: 'match-1',
              watchId: aboveTargetWatch.id,
              fingerprint: 'amazon:code:TECH10',
              source: 'MELHORES_CARTOES',
              sourceUrl: 'https://www.amazon.com.br/promo',
              code: 'TECH10',
              title: '10% OFF em eletrônicos',
              description: null,
              discountType: 'PERCENTAGE',
              discountValue: 10,
              minSpend: 300,
              maxDiscount: null,
              estimatedPrice: 585,
              reachesTarget: true,
              confidence: 'HIGH',
              aiReason: 'Válido em eletrônicos no app.',
              expiresAt: null,
              isActive: true,
              firstSeenAt: '2026-12-20T12:15:00.000Z',
              lastSeenAt: '2026-12-20T12:15:00.000Z',
              notifiedAt: null,
            },
          },
        ],
      }),
      markCouponsNotified: vi.fn().mockResolvedValue(undefined),
      syncOnPageCouponForWatch: vi.fn().mockResolvedValue(undefined),
    };

    const fetchFn = vi.fn();

    const summary = await runPromotionPriceAlertsJob({
      service,
      couponService,
      env: { TELEGRAM_BOT_TOKEN: 'bot-token', TELEGRAM_CHAT_ID: '12345' },
      fetchFn: fetchFn as unknown as typeof fetch,
      log: () => undefined,
    });

    expect(summary.delivery).toBe('none');
    expect(summary.alertedCount).toBe(0);
    expect(summary.blockedCount).toBe(2);
    expect(summary.errorCount).toBe(1);
    expect(couponService.syncCouponsForActiveWatches).toHaveBeenCalledOnce();
    expect(couponService.markCouponsNotified).not.toHaveBeenCalled();
    expect(service.recordAlertsDelivered).not.toHaveBeenCalled();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('notifies Telegram on unexpected job failure and falls back to error email if Telegram fails', async () => {
    const service = makeMockService({
      checkAllActiveWatches: vi.fn().mockRejectedValue(new Error('DB connection lost')),
    });
    const sendErrorEmail = vi.fn().mockResolvedValue(undefined);
    const telegramOkFetch = vi.fn().mockResolvedValue(new Response('{"ok":true}', { status: 200 }));

    await expect(
      runPromotionPriceAlertsJob({
        service,
        env: { TELEGRAM_BOT_TOKEN: 'bot-token', TELEGRAM_CHAT_ID: '12345' },
        fetchFn: telegramOkFetch as unknown as typeof fetch,
        sendErrorEmail,
        log: () => undefined,
      }),
    ).rejects.toThrow('DB connection lost');

    expect(telegramOkFetch).toHaveBeenCalledOnce();
    const requestInit = telegramOkFetch.mock.calls[0]?.[1] as { body: string };
    const body = JSON.parse(requestInit.body) as { text: string };
    expect(body.text).toContain('promotion check job failed');
    expect(body.text).toContain('DB connection lost');
    expect(sendErrorEmail).not.toHaveBeenCalled();

    const telegramFailFetch = vi.fn().mockResolvedValue(new Response('Error', { status: 500 }));
    await expect(
      runPromotionPriceAlertsJob({
        service,
        env: { TELEGRAM_BOT_TOKEN: 'bot-token', TELEGRAM_CHAT_ID: '12345' },
        fetchFn: telegramFailFetch as unknown as typeof fetch,
        sendErrorEmail,
        log: () => undefined,
      }),
    ).rejects.toThrow('DB connection lost');

    expect(sendErrorEmail).toHaveBeenCalledOnce();
  });

  it('reads the latest alert timestamp across all watches via PromotionService.getLatestAlertedAt', async () => {
    const latestDate = new Date('2026-12-28T12:15:00.000Z');
    const findFirst = vi.fn().mockResolvedValue({ lastAlertedAt: latestDate });
    const fakeDb = {
      promotionWatch: { findFirst },
    } as unknown as PrismaClient;

    const service = createPromotionService({ db: fakeDb, delayMs: 0 });
    const result = await service.getLatestAlertedAt();

    expect(result).toEqual(latestDate);
    expect(findFirst).toHaveBeenCalledWith({
      where: { lastAlertedAt: { not: null } },
      orderBy: { lastAlertedAt: 'desc' },
      select: { lastAlertedAt: true },
    });
  });
});
