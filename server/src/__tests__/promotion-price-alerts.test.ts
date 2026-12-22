import { describe, expect, it, vi } from 'vitest';
import {
  buildPromotionAlertText,
  buildPromotionJobFailureText,
  buildPromotionStdoutSummary,
  runPromotionPriceAlertsJob,
} from '../jobs/promotion-price-alerts.js';
import type { PromotionCouponService } from '../services/promotions/promotion-coupon-service.js';
import type { PromotionService, PromotionWatchDto } from '../services/promotions/promotion-service.js';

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
    recordAlertsDelivered: vi.fn().mockResolvedValue(undefined),
    markBought: vi.fn(),
    archiveWatch: vi.fn(),
    restoreWatch: vi.fn(),
    deleteWatch: vi.fn(),
    ...overrides,
  };
}

describe('promotion-price-alerts job', () => {
  it('formats Telegram alert messages and stdout summaries cleanly', () => {
    const watch = makeWatchDto();
    const blockedWatch = makeWatchDto({
      id: 'w-2',
      name: 'Echo Dot',
      store: 'MAGALU',
      url: 'https://www.magazineluiza.com.br/echo-dot/p/12345/',
      lastFetchStatus: 'BLOCKED',
      lastFetchError: 'Access blocked by anti-bot challenge',
      isTargetReached: false,
    });

    const alertText = buildPromotionAlertText(
      [{ watch, reason: 'FIRST_DROP' }],
      [{ watch: blockedWatch, status: 'BLOCKED', errorMessage: 'Access blocked by anti-bot challenge' }],
    );
    expect(alertText).toContain('Kindle Paperwhite [Amazon BR]');
    expect(alertText).toContain('Target price reached!');
    expect(alertText).toContain('Check errors / blocked (1)');
    expect(alertText).toContain('Echo Dot [Magalu]: BLOCKED — Access blocked by anti-bot challenge');

    const errorOnlyText = buildPromotionAlertText(
      [],
      [{ watch: blockedWatch, status: 'ERROR', errorMessage: 'HTTP 503' }],
    );
    expect(errorOnlyText).toContain('promotion check errors');
    expect(errorOnlyText).toContain('Echo Dot [Magalu]: ERROR — HTTP 503');

    const failureText = buildPromotionJobFailureText(new Error('Database connection lost'));
    expect(failureText).toContain('promotion check job failed');
    expect(failureText).toContain('Database connection lost');

    const stdout = buildPromotionStdoutSummary([watch]);
    expect(stdout).toContain('Target reached (1/1)');
    expect(stdout).toContain('Kindle Paperwhite');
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
    expect(service.checkAllActiveWatches).not.toHaveBeenCalled();
    expect(service.recordAlertsDelivered).not.toHaveBeenCalled();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('sends Telegram alert and persists lastAlertedPrice only after delivery succeeds', async () => {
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
    const fetchFn = vi.fn().mockResolvedValue(new Response('{"ok":true}', { status: 200 }));

    const summary = await runPromotionPriceAlertsJob({
      service,
      env: { TELEGRAM_BOT_TOKEN: 'bot-token', TELEGRAM_CHAT_ID: '12345' },
      fetchFn: fetchFn as unknown as typeof fetch,
      log: () => undefined,
    });

    expect(summary.delivery).toBe('telegram');
    expect(summary.alertedCount).toBe(1);
    expect(service.recordAlertsDelivered).toHaveBeenCalledWith([
      { watchId: 'w-1', price: 549.9 },
    ]);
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

  it('sends Telegram notification when checks fail or are blocked even with no price alerts', async () => {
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
      ]),
    });
    const fetchFn = vi.fn().mockResolvedValue(new Response('{"ok":true}', { status: 200 }));

    const summary = await runPromotionPriceAlertsJob({
      service,
      env: { TELEGRAM_BOT_TOKEN: 'bot-token', TELEGRAM_CHAT_ID: '12345' },
      fetchFn: fetchFn as unknown as typeof fetch,
      log: () => undefined,
    });

    expect(summary.delivery).toBe('telegram');
    expect(summary.alertedCount).toBe(0);
    expect(summary.blockedCount).toBe(1);
    expect(summary.errorCount).toBe(1);
    expect(service.recordAlertsDelivered).not.toHaveBeenCalled();

    expect(fetchFn).toHaveBeenCalledOnce();
    const requestInit = fetchFn.mock.calls[0]?.[1] as { body: string };
    const body = JSON.parse(requestInit.body) as { text: string };
    expect(body.text).toContain('promotion check errors');
    expect(body.text).toContain('Echo Dot [Magalu]: BLOCKED — Access blocked by anti-bot protection');
    expect(body.text).toContain('Monitor 4K [Other]: ERROR — Request timed out');
  });

  it('does not send notifications when watches are only OUT_OF_STOCK or above target', async () => {
    const outOfStockWatch = makeWatchDto({
      id: 'w-4',
      lastFetchStatus: 'OUT_OF_STOCK',
      isTargetReached: false,
    });
    const service = makeMockService({
      checkAllActiveWatches: vi.fn().mockResolvedValue([
        {
          watch: outOfStockWatch,
          check: {
            id: 'c-4',
            watchId: outOfStockWatch.id,
            price: null,
            status: 'OUT_OF_STOCK',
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
    const fetchFn = vi.fn();

    const summary = await runPromotionPriceAlertsJob({
      service,
      env: { TELEGRAM_BOT_TOKEN: 'bot-token', TELEGRAM_CHAT_ID: '12345' },
      fetchFn: fetchFn as unknown as typeof fetch,
      log: () => undefined,
    });

    expect(summary.delivery).toBe('none');
    expect(summary.alertedCount).toBe(0);
    expect(summary.blockedCount).toBe(0);
    expect(summary.errorCount).toBe(0);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('falls back to Resend email for check-error notifications when Telegram fails', async () => {
    const erroredWatch = makeWatchDto({
      id: 'w-5',
      name: 'SSD 1TB',
      lastFetchStatus: 'ERROR',
      lastFetchError: 'HTTP 502',
      isTargetReached: false,
    });
    const service = makeMockService({
      checkAllActiveWatches: vi.fn().mockResolvedValue([
        {
          watch: erroredWatch,
          check: {
            id: 'c-5',
            watchId: erroredWatch.id,
            price: null,
            status: 'ERROR',
            provider: 'direct',
            errorMessage: 'HTTP 502',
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
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(new Response('Bad Gateway', { status: 502 }))
      .mockResolvedValueOnce(new Response('{"id":"email-2"}', { status: 200 }));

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
    expect(summary.errorCount).toBe(1);
    expect(service.recordAlertsDelivered).not.toHaveBeenCalled();

    const emailInit = fetchFn.mock.calls[1]?.[1] as { body: string };
    const emailBody = JSON.parse(emailInit.body) as { subject: string; html: string };
    expect(emailBody.subject).toContain('Promotion check errors');
    expect(emailBody.html).toContain('SSD 1TB');
    expect(emailBody.html).toContain('HTTP 502');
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

  it('sends Telegram alert for newly matched coupons and marks them notified only after delivery succeeds', async () => {
    const watch = makeWatchDto({ currentPrice: 650, targetPrice: 600, isTargetReached: false });
    const service = makeMockService({
      checkAllActiveWatches: vi.fn().mockResolvedValue([
        {
          watch,
          check: {
            id: 'c-1',
            watchId: watch.id,
            price: 650,
            status: 'OK',
            provider: 'direct',
            errorMessage: null,
            checkedAt: '2026-12-20T12:15:00.000Z',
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
            source: 'MELHORES_CARTOES',
            target: 'https://www.melhorescartoes.com.br/cupom-desconto.html',
            storeKey: null,
            status: 'OK',
            couponsFound: 5,
            provider: 'direct',
            errorMessage: null,
          },
        ],
        unnotifiedMatches: [
          {
            watchId: watch.id,
            watchName: watch.name,
            watchStore: watch.store,
            watchUrl: watch.url,
            watchCurrentPrice: 650,
            watchTargetPrice: 600,
            coupon: {
              id: 'match-1',
              watchId: watch.id,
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

    const fetchFn = vi.fn().mockResolvedValue(new Response('{"ok":true}', { status: 200 }));
    const summary = await runPromotionPriceAlertsJob({
      service,
      couponService,
      env: { TELEGRAM_BOT_TOKEN: 'bot-token', TELEGRAM_CHAT_ID: '12345' },
      fetchFn: fetchFn as unknown as typeof fetch,
      log: () => undefined,
    });

    expect(summary.delivery).toBe('telegram');
    expect(summary.couponAlertsCount).toBe(1);
    expect(couponService.markCouponsNotified).toHaveBeenCalledWith(['match-1']);

    const requestInit = fetchFn.mock.calls[0]?.[1] as { body: string };
    const body = JSON.parse(requestInit.body) as { text: string };
    expect(body.text).toContain('possible coupons found');
    expect(body.text).toContain('TECH10');
    expect(body.text).toContain('reaches target!');
    expect(body.text).toContain('verify at checkout');
  });
});
