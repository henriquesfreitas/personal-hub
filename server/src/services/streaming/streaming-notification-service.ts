import type {
  StreamingMediaType,
  StreamingPlatform,
  StreamingSourceStatus,
  StreamingSyncStatus,
} from '../../generated/prisma/client.js';
import { formatBrasiliaTimestamp } from '../../lib/date.js';
import {
  sendJobErrorEmail,
  sendTelegramMessage,
  type SendTelegramOptions,
} from '../../lib/notifications.js';

export interface NotifiableWatchlistTitle {
  id: string;
  title: string;
  mediaType: StreamingMediaType;
  imdbRating: number | null;
  platforms: StreamingPlatform[];
  hboMaxUrl: string | null;
  globoplayUrl: string | null;
  imdbUrl: string | null;
}

export interface StreamingNotificationPayload {
  runStatus: StreamingSyncStatus;
  newlyAvailableWatchlist: readonly NotifiableWatchlistTitle[];
  limitations: readonly string[];
  errorMessage: string | null;
  checkedAt?: Date;
}

export interface DeliverStreamingNotificationsOptions extends SendTelegramOptions {
  allowEmailFallback?: boolean;
  sendErrorEmailImpl?: typeof sendJobErrorEmail;
}

export interface DeliverStreamingNotificationsResult {
  attempted: boolean;
  notified: boolean;
  error: string | null;
}

/** Returns true when Telegram bot token and chat ID are configured via options or environment. */
export function isTelegramConfigured(options: SendTelegramOptions = {}): boolean {
  const env = options.env ?? process.env;
  const botToken = (options.botToken ?? env['TELEGRAM_BOT_TOKEN'] ?? '').trim();
  const chatId = (options.chatId ?? env['TELEGRAM_CHAT_ID'] ?? '').trim();
  return botToken.length > 0 && chatId.length > 0;
}

export function shouldSendStreamingTelegram(payload: StreamingNotificationPayload): boolean {
  return (
    payload.newlyAvailableWatchlist.length > 0 ||
    payload.runStatus === 'PARTIAL' ||
    payload.runStatus === 'FAILED'
  );
}

function formatPlatformNames(platforms: readonly StreamingPlatform[]): string {
  return platforms
    .map((platform) => (platform === 'HBO_MAX' ? 'HBO Max' : 'Globoplay'))
    .join(' + ');
}

function formatTitleBlock(item: NotifiableWatchlistTitle): string[] {
  const typeLabel =
    item.mediaType === 'NOVELA' ? 'Novela' : item.mediaType === 'SERIES' ? 'Série' : 'Filme';
  const ratingLabel = item.imdbRating !== null ? `IMDb ${item.imdbRating.toFixed(1)}` : 'IMDb N/A';
  const platformLabel = formatPlatformNames(item.platforms);
  const link = item.hboMaxUrl ?? item.globoplayUrl ?? item.imdbUrl;

  const lines = [`• [${typeLabel}] ${item.title} (${ratingLabel}) — ${platformLabel}`];
  if (link) {
    lines.push(`  ${link}`);
  }
  return lines;
}

export function buildStreamingNotificationText(payload: StreamingNotificationPayload): string {
  const checkedAt = formatBrasiliaTimestamp(payload.checkedAt ?? new Date());

  const lines: string[] = [];

  if (payload.runStatus === 'FAILED') {
    lines.push(`⚠️ Finance Manager — Sync de Streaming FALHOU (${checkedAt} Brasília)`);
  } else if (payload.runStatus === 'PARTIAL') {
    lines.push(`⚠️ Finance Manager — Streaming (${checkedAt} Brasília — com limitações)`);
  } else {
    lines.push(`🎬 Finance Manager — Watchlist no Streaming (${checkedAt} Brasília)`);
  }

  if (payload.newlyAvailableWatchlist.length > 0) {
    lines.push(
      '',
      `🍿 Novos títulos da sua IMDb Watchlist disponíveis (${String(payload.newlyAvailableWatchlist.length)}):`,
    );
    for (const item of payload.newlyAvailableWatchlist) {
      lines.push(...formatTitleBlock(item));
    }
  }

  if (payload.errorMessage) {
    lines.push('', `❌ Erro: ${payload.errorMessage}`);
  }

  if (payload.limitations.length > 0) {
    lines.push('', '⚠️ Avisos / limitações:');
    for (const limitation of payload.limitations.slice(0, 8)) {
      lines.push(`- ${limitation}`);
    }
  }

  return lines.join('\n');
}

export async function deliverStreamingNotifications(
  payload: StreamingNotificationPayload,
  options: DeliverStreamingNotificationsOptions = {},
): Promise<DeliverStreamingNotificationsResult> {
  if (!shouldSendStreamingTelegram(payload)) {
    return { attempted: false, notified: false, error: null };
  }

  const message = buildStreamingNotificationText(payload);

  try {
    await sendTelegramMessage(message, options);
    return { attempted: true, notified: true, error: null };
  } catch (telegramError: unknown) {
    const errorMessage =
      telegramError instanceof Error ? telegramError.message : String(telegramError);
    if (options.allowEmailFallback) {
      const emailFn = options.sendErrorEmailImpl ?? sendJobErrorEmail;
      try {
        await emailFn(
          'streaming catalog sync',
          new Error(`Telegram delivery failed (${errorMessage}).\n\n${message}`),
        );
      } catch {
        // Preserve original Telegram error as primary diagnostic.
      }
    }
    return { attempted: true, notified: false, error: errorMessage.slice(0, 500) };
  }
}

export interface StreamingStdoutSummary {
  totalCatalogTitles: number;
  unviewedCatalogTitles: number;
  totalWatchlistTitles: number;
  availableWatchlistTitles: readonly NotifiableWatchlistTitle[];
  watchlistAutoSyncEnabled: boolean;
  lastWatchlistSyncStatus: StreamingSourceStatus | null;
  latestRun: {
    status: StreamingSyncStatus;
    startedAt: Date;
    sourcesCheckedCount: number;
    sourcesSucceededCount: number;
    limitations: string[];
    errorMessage: string | null;
  } | null;
}

export function formatStreamingStatusStdout(summary: StreamingStdoutSummary): string {
  const lines: string[] = ['🎬 Finance Manager — Streaming Catalog (HBO Max & Globoplay IMDb ≥ 7.0)'];

  if (summary.latestRun) {
    const when = formatBrasiliaTimestamp(summary.latestRun.startedAt);
    lines.push(
      `Último sync: ${when} — ${summary.latestRun.status} (${String(summary.latestRun.sourcesSucceededCount)}/${String(summary.latestRun.sourcesCheckedCount)} fontes OK)`,
    );
    if (summary.latestRun.errorMessage) {
      lines.push(`Erro: ${summary.latestRun.errorMessage}`);
    }
    if (summary.latestRun.limitations.length > 0) {
      lines.push(`Avisos: ${summary.latestRun.limitations.slice(0, 3).join('; ')}`);
    }
  } else {
    lines.push('Nenhum sync executado ainda.');
  }

  lines.push(
    `Catálogo 7+: ${String(summary.totalCatalogTitles)} título(s) (${String(summary.unviewedCatalogTitles)} não visto(s))`,
    `IMDb Watchlist: ${String(summary.totalWatchlistTitles)} título(s) | auto-sync=${summary.watchlistAutoSyncEnabled ? 'ON' : 'OFF'} | status=${summary.lastWatchlistSyncStatus ?? 'N/A'}`,
  );

  if (summary.availableWatchlistTitles.length > 0) {
    lines.push('', `🍿 Watchlist não assistida disponível (${String(summary.availableWatchlistTitles.length)}):`);
    for (const item of summary.availableWatchlistTitles.slice(0, 15)) {
      lines.push(...formatTitleBlock(item));
    }
  }

  return lines.join('\n');
}
