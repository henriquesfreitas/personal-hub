import { describe, expect, it, vi } from 'vitest';
import {
  buildStreamingNotificationText,
  deliverStreamingNotifications,
  formatStreamingStatusStdout,
  isTelegramConfigured,
  shouldSendStreamingTelegram,
} from '../services/streaming/streaming-notification-service.js';

describe('streaming-notification-service', () => {
  it('sends alerts only on newly available watchlist titles or PARTIAL/FAILED runs', async () => {
    expect(
      shouldSendStreamingTelegram({
        runStatus: 'SUCCESS',
        newlyAvailableWatchlist: [],
        limitations: [],
        errorMessage: null,
      }),
    ).toBe(false);

    const skipped = await deliverStreamingNotifications({
      runStatus: 'SUCCESS',
      newlyAvailableWatchlist: [],
      limitations: [],
      errorMessage: null,
    });
    expect(skipped).toEqual({ attempted: false, notified: false, error: null });

    expect(
      shouldSendStreamingTelegram({
        runStatus: 'PARTIAL',
        newlyAvailableWatchlist: [],
        limitations: ['Watchlist blocked'],
        errorMessage: null,
      }),
    ).toBe(true);

    expect(
      shouldSendStreamingTelegram({
        runStatus: 'SUCCESS',
        newlyAvailableWatchlist: [
          {
            id: '1',
            title: 'The Last of Us',
            mediaType: 'SERIES',
            imdbRating: 8.7,
            platforms: ['HBO_MAX'],
            hboMaxUrl: 'https://play.max.com/tlou',
            globoplayUrl: null,
            imdbUrl: 'https://www.imdb.com/title/tt3581920/',
          },
        ],
        limitations: [],
        errorMessage: null,
      }),
    ).toBe(true);
  });

  it('delivers via Telegram and falls back to Resend email when Telegram fails', async () => {
    const fetchOk = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('ok', { status: 200 }));
    const okResult = await deliverStreamingNotifications(
      {
        runStatus: 'SUCCESS',
        newlyAvailableWatchlist: [
          {
            id: '1',
            title: 'Ainda Estou Aqui',
            mediaType: 'MOVIE',
            imdbRating: 8.5,
            platforms: ['GLOBOPLAY'],
            hboMaxUrl: null,
            globoplayUrl: 'https://globoplay.globo.com/ainda-estou-aqui',
            imdbUrl: 'https://www.imdb.com/title/tt14961016/',
          },
        ],
        limitations: [],
        errorMessage: null,
      },
      { botToken: 'tok', chatId: '123', fetchImpl: fetchOk },
    );
    expect(okResult).toEqual({ attempted: true, notified: true, error: null });

    const fetchFail = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('err', { status: 500 }));
    const emailSpy = vi.fn(async () => undefined);

    const failResult = await deliverStreamingNotifications(
      {
        runStatus: 'FAILED',
        newlyAvailableWatchlist: [],
        limitations: ['JustWatch error'],
        errorMessage: 'All sources failed',
      },
      {
        botToken: 'tok',
        chatId: '123',
        fetchImpl: fetchFail,
        allowEmailFallback: true,
        sendErrorEmailImpl: emailSpy,
      },
    );
    expect(failResult.attempted).toBe(true);
    expect(failResult.notified).toBe(false);
    expect(emailSpy).toHaveBeenCalledOnce();
  });

  it('formats notification and stdout messages with key metadata', () => {
    const text = buildStreamingNotificationText({
      runStatus: 'SUCCESS',
      newlyAvailableWatchlist: [
        {
          id: '1',
          title: 'Succession',
          mediaType: 'SERIES',
          imdbRating: 8.9,
          platforms: ['HBO_MAX'],
          hboMaxUrl: 'https://play.max.com/succession',
          globoplayUrl: null,
          imdbUrl: 'https://www.imdb.com/title/tt7660850/',
        },
      ],
      limitations: [],
      errorMessage: null,
      checkedAt: new Date('2026-12-20T12:45:00Z'),
    });
    expect(text).toContain('Succession');
    expect(text).toContain('HBO Max');
    expect(text).toContain('IMDb 8.9');

    const stdout = formatStreamingStatusStdout({
      totalCatalogTitles: 42,
      unviewedCatalogTitles: 30,
      totalWatchlistTitles: 5,
      availableWatchlistTitles: [],
      watchlistAutoSyncEnabled: false,
      lastWatchlistSyncStatus: 'OK',
      latestRun: {
        status: 'SUCCESS',
        startedAt: new Date('2026-12-20T12:45:00Z'),
        sourcesCheckedCount: 4,
        sourcesSucceededCount: 4,
        limitations: [],
        errorMessage: null,
      },
    });
    expect(stdout).toContain('42 título(s)');
    expect(stdout).toContain('auto-sync=OFF');
  });

  it('detects whether Telegram credentials are configured', () => {
    expect(isTelegramConfigured({ env: {} })).toBe(false);
    expect(isTelegramConfigured({ env: { TELEGRAM_BOT_TOKEN: 'tok' } })).toBe(false);
    expect(isTelegramConfigured({ env: { TELEGRAM_BOT_TOKEN: 'tok', TELEGRAM_CHAT_ID: '123' } })).toBe(true);
    expect(isTelegramConfigured({ botToken: 'tok', chatId: '123', env: {} })).toBe(true);
  });
});
