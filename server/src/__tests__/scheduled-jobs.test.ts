import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '../generated/prisma/client.js';

const mockFetchQuotes = vi.fn();
const mockSendTelegramMessage = vi.fn();
const mockSendResendEmail = vi.fn();
const mockSendJobErrorEmail = vi.fn();
const mockRunCorporateEventCheck = vi.fn();
const mockRunConcursoSearch = vi.fn();
const mockEnsureStreamingConfig = vi.fn();
const mockRunStreamingSync = vi.fn();

vi.mock('../services/yahoo-finance-quote-service.js', () => ({
  fetchQuotes: (...args: unknown[]) => mockFetchQuotes(...args),
}));

vi.mock('../lib/notifications.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/notifications.js')>();
  return {
    ...actual,
    sendTelegramMessage: (...args: unknown[]) => mockSendTelegramMessage(...args),
    sendResendEmail: (...args: unknown[]) => mockSendResendEmail(...args),
    sendJobErrorEmail: (...args: unknown[]) => mockSendJobErrorEmail(...args),
  };
});

vi.mock('../services/corporate-events/corporate-event-sync-service.js', () => ({
  runCorporateEventCheck: (...args: unknown[]) => mockRunCorporateEventCheck(...args),
}));

vi.mock('../services/concursos/concurso-sync-service.js', () => ({
  runConcursoSearch: (...args: unknown[]) => mockRunConcursoSearch(...args),
}));

vi.mock('../services/streaming/streaming-sync-service.js', () => ({
  ensureStreamingConfig: (...args: unknown[]) => mockEnsureStreamingConfig(...args),
  runStreamingSync: (...args: unknown[]) => mockRunStreamingSync(...args),
}));

import { buildTargetAlertText, runTargetPriceAlertsTask } from '../jobs/target-price-alerts.js';
import { runCorporateEventsCheckTask } from '../jobs/corporate-events-check.js';
import { runConcursosSearchTask } from '../jobs/concursos-search.js';
import { runStreamingSyncTask } from '../jobs/streaming-sync.js';

function dec(val: number) {
  return { toNumber: () => val };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  process.exitCode = undefined;
});

describe('target-price-alerts job', () => {
  it('prints stdout summary when printOnly is true (both reached and empty)', async () => {
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const prisma = {
      investment: {
        findMany: vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([
          {
            ticker: 'ITUB3',
            displayName: null,
            type: 'STOCK',
            targetSellPrice: dec(35),
            targetBuyPrice: null,
            currentValue: null,
            treasuryProduct: null,
          },
          {
            ticker: 'FIXED-1',
            displayName: 'CDB Inter',
            type: 'FIXED_INCOME',
            targetSellPrice: dec(1000),
            targetBuyPrice: null,
            currentValue: dec(1050),
            treasuryProduct: null,
          },
        ]),
      },
    } as unknown as PrismaClient;

    mockFetchQuotes.mockResolvedValueOnce(new Map([['ITUB3', { currentPrice: 36, dailyChangePercent: 1 }]]));

    await runTargetPriceAlertsTask(prisma, { printOnly: true, log: vi.fn() });
    expect(consoleSpy).toHaveBeenCalledWith('No price targets are currently reached.');

    await runTargetPriceAlertsTask(prisma, { printOnly: true, log: vi.fn() });
    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('ITUB3'));
    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('CDB Inter'));
    expect(mockSendTelegramMessage).not.toHaveBeenCalled();
  });

  it('delivers reached target alerts to Telegram and stays silent when none reached', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const prisma = {
      investment: {
        findMany: vi
          .fn()
          .mockResolvedValueOnce([
            {
              ticker: 'MISSING3',
              displayName: null,
              type: 'STOCK',
              targetSellPrice: dec(50),
              targetBuyPrice: null,
              currentValue: null,
              treasuryProduct: null,
            },
          ])
          .mockResolvedValueOnce([
            {
              ticker: 'TESOURO-IPCA',
              displayName: null,
              type: 'TREASURY',
              targetSellPrice: null,
              targetBuyPrice: dec(4000),
              currentValue: dec(3900),
              treasuryProduct: { name: 'IPCA+ 2035' },
            },
          ]),
      },
    } as unknown as PrismaClient;

    mockFetchQuotes.mockResolvedValueOnce(new Map([['MISSING3', null]]));
    mockSendTelegramMessage.mockResolvedValueOnce(undefined);

    await runTargetPriceAlertsTask(prisma, { printOnly: false, log: vi.fn() });
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('MISSING3'));
    expect(mockSendTelegramMessage).not.toHaveBeenCalled();

    await runTargetPriceAlertsTask(prisma, { printOnly: false, log: vi.fn() });
    expect(mockSendTelegramMessage).toHaveBeenCalledWith(expect.stringContaining('IPCA+ 2035'));
    expect(mockSendResendEmail).not.toHaveBeenCalled();
  });

  it('falls back to Resend email when Telegram fails, and avoids double-sending job error email if Resend also fails', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const prisma = {
      investment: {
        findMany: vi.fn().mockResolvedValue([
          {
            ticker: 'VALE3',
            displayName: null,
            type: 'STOCK',
            targetSellPrice: dec(60),
            targetBuyPrice: null,
            currentValue: null,
            treasuryProduct: null,
          },
        ]),
      },
    } as unknown as PrismaClient;

    mockFetchQuotes.mockResolvedValue(new Map([['VALE3', { currentPrice: 65, dailyChangePercent: 2 }]]));
    mockSendTelegramMessage.mockRejectedValueOnce(new Error('Telegram 500'));
    mockSendResendEmail.mockResolvedValueOnce({ status: 200, id: 'email-1' });

    await runTargetPriceAlertsTask(prisma, { printOnly: false, log: vi.fn() });
    expect(mockSendResendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        subject: '[Finance Manager] Price target alert (Telegram delivery failed)',
        html: expect.stringContaining('VALE3'),
      }),
    );

    mockSendTelegramMessage.mockRejectedValueOnce(new Error('Telegram 500'));
    mockSendResendEmail.mockRejectedValueOnce(new Error('Resend down'));

    await expect(runTargetPriceAlertsTask(prisma, { printOnly: false, log: vi.fn() })).rejects.toThrow(
      'Telegram delivery and email fallback both failed',
    );
    expect(mockSendJobErrorEmail).not.toHaveBeenCalled();
  });

  it('sends job error email on unexpected DB failure before fallback is attempted', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const prisma = {
      investment: {
        findMany: vi.fn().mockRejectedValueOnce(new Error('DB connection lost')),
      },
    } as unknown as PrismaClient;
    mockSendJobErrorEmail.mockResolvedValueOnce(undefined);

    await expect(runTargetPriceAlertsTask(prisma, { printOnly: false, log: vi.fn() })).rejects.toThrow(
      'DB connection lost',
    );
    expect(mockSendJobErrorEmail).toHaveBeenCalledWith('price target alerts', expect.any(Error));
  });

  it('formats alert text clearly with reached buy and sell targets', () => {
    const text = buildTargetAlertText([
      {
        ticker: 'PETR4',
        currentPrice: 38.5,
        sellTarget: 38,
        buyTarget: 40,
        reached: ['SELL', 'BUY'],
      },
    ]);
    expect(text).toContain('PETR4');
    expect(text).toContain('Sell target reached');
    expect(text).toContain('Buy target reached');
  });
});

describe('corporate-events-check job', () => {
  it('prints pending events in printOnly mode', async () => {
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const prisma = {
      corporateEvent: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'evt-1',
            type: 'SPLIT',
            title: 'Desdobramento 2:1',
            summary: 'Split approved',
            eventDate: new Date('2026-06-01T00:00:00.000Z'),
            sourceName: 'B3',
            sourceUrl: 'https://example.com/evt-1',
            updates: null,
            suggestedAction: null,
            investment: { ticker: 'WEGE3' },
          },
        ]),
      },
      corporateEventCheckRun: {
        findFirst: vi.fn().mockResolvedValue(null),
      },
    } as unknown as PrismaClient;

    await runCorporateEventsCheckTask(prisma, { printOnly: true, log: vi.fn() });
    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('WEGE3'));
    expect(mockRunCorporateEventCheck).not.toHaveBeenCalled();
  });

  it('logs summary and sets exitCode = 1 when scheduled run fails', async () => {
    const log = vi.fn();
    mockRunCorporateEventCheck.mockResolvedValueOnce({
      runId: 'run-1',
      status: 'FAILED',
      tickersCheckedCount: 3,
      sourcesCheckedCount: 4,
      sourcesSucceededCount: 1,
      rawEventsFetchedCount: 0,
      newAlertsCount: 0,
      aiStatus: 'SKIPPED',
      aiModel: null,
      telegramNotified: false,
      limitations: ['CVM unreachable'],
    });

    await runCorporateEventsCheckTask({} as PrismaClient, { printOnly: false, log });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('Finished run run-1: status=FAILED'));
    expect(log).toHaveBeenCalledWith('[corporate-events] Limitations: CVM unreachable');
    expect(process.exitCode).toBe(1);
  });
});

describe('concursos-search job', () => {
  it('prints active concursos in printOnly mode', async () => {
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const prisma = {
      concurso: { findMany: vi.fn().mockResolvedValue([]) },
      concursoSearchRun: { findFirst: vi.fn().mockResolvedValue(null) },
    } as unknown as PrismaClient;

    await runConcursosSearchTask(prisma, { printOnly: true, log: vi.fn() });
    expect(consoleSpy).toHaveBeenCalledTimes(1);
    expect(mockRunConcursoSearch).not.toHaveBeenCalled();
  });

  it('logs scheduled search summary and sets exitCode = 1 when run fails', async () => {
    const log = vi.fn();
    mockRunConcursoSearch.mockResolvedValueOnce({
      runId: 'run-c1',
      status: 'FAILED',
      sourcesCheckedCount: 2,
      sourcesSucceededCount: 0,
      itemsScrapedCount: 0,
      candidatesEvaluatedCount: 0,
      newFoundCount: 0,
      reopenedOrOpenedCount: 0,
      closedCount: 0,
      aiStatus: 'SKIPPED',
      aiModel: null,
      telegramNotified: false,
      limitations: ['All portals timed out'],
    });

    await runConcursosSearchTask({} as PrismaClient, { printOnly: false, log });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('Finished run run-c1: status=FAILED'));
    expect(log).toHaveBeenCalledWith('[concursos] Limitations: All portals timed out');
    expect(process.exitCode).toBe(1);
  });
});

describe('streaming-sync job', () => {
  it('prints filtered catalog and available watchlist status in printOnly mode', async () => {
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    mockEnsureStreamingConfig.mockResolvedValueOnce({
      minImdbRating: 7.0,
      watchlistAutoSyncEnabled: true,
      lastWatchlistSyncStatus: 'OK',
    });
    const prisma = {
      streamingTitle: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 't-1',
            title: 'Andor',
            mediaType: 'SERIES',
            imdbRating: 8.5,
            platforms: ['HBO_MAX'],
            hboMaxUrl: 'https://example.com/andor',
            globoplayUrl: null,
            imdbUrl: 'https://www.imdb.com/title/tt9253284/',
            inWatchlist: true,
            isViewed: false,
          },
          {
            id: 't-2',
            title: 'Low Rated',
            mediaType: 'MOVIE',
            imdbRating: 5.0,
            platforms: ['GLOBOPLAY'],
            hboMaxUrl: null,
            globoplayUrl: 'https://example.com/low',
            imdbUrl: null,
            inWatchlist: false,
            isViewed: false,
          },
        ]),
      },
      streamingSyncRun: { findFirst: vi.fn().mockResolvedValue(null) },
    } as unknown as PrismaClient;

    await runStreamingSyncTask(prisma, { printOnly: true, log: vi.fn() });
    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('Andor'));
    expect(mockRunStreamingSync).not.toHaveBeenCalled();
  });

  it('logs scheduled streaming sync summary and sets exitCode = 1 when run fails', async () => {
    const log = vi.fn();
    mockRunStreamingSync.mockResolvedValueOnce({
      runId: 'run-s1',
      status: 'FAILED',
      sourcesCheckedCount: 3,
      sourcesSucceededCount: 1,
      catalogTitlesFetchedCount: 0,
      watchlistTitlesFetchedCount: 0,
      newCatalogTitlesCount: 0,
      newWatchlistMatchesCount: 0,
      telegramNotified: false,
      limitations: ['JustWatch blocked'],
    });

    await runStreamingSyncTask({} as PrismaClient, { printOnly: false, log });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('Finished run run-s1: status=FAILED'));
    expect(log).toHaveBeenCalledWith('[streaming] Limitations: JustWatch blocked');
    expect(process.exitCode).toBe(1);
  });
});
