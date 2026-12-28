import 'dotenv/config';
import { isDirectExecution, runCronJob } from '../lib/cron-runner.js';
import { formatBrasiliaTimestamp, getTodaySaoPauloIso } from '../lib/date.js';
import {
  deliverWithTelegramFallback,
  sendJobErrorEmail,
  sendResendEmail,
  sendTelegramMessage,
  TELEGRAM_SAFE_CHUNK_LIMIT,
} from '../lib/notifications.js';
import { escapeHtml, formatCurrencyBrl as formatCurrency } from '../lib/text.js';
import {
  createPromotionCouponService,
  type PromotionCouponService,
} from '../services/promotions/promotion-coupon-service.js';
import type { CouponSourceFetchLog } from '../services/promotions/promotion-coupon-types.js';
import {
  createPromotionService,
  type PromotionCheckResult,
  type PromotionService,
  type PromotionWatchDto,
} from '../services/promotions/promotion-service.js';

export interface PromotionAlertEntry {
  watch: PromotionWatchDto;
  reason: 'FIRST_DROP' | 'LOWER_PRICE';
}

function formatPromotionSummaryLine(
  watch: Pick<PromotionWatchDto, 'name' | 'targetPrice' | 'currentPrice'>,
): string {
  const cleanName = watch.name.replace(/\s+/g, ' ').trim();
  const targetText = formatCurrency(watch.targetPrice);
  const reachedText = watch.currentPrice !== null ? formatCurrency(watch.currentPrice) : 'N/A';
  return `• ${cleanName} — Target: ${targetText} | Reached: ${reachedText}`;
}

/**
 * Guarantees the formatted promotion summary always fits inside a single Telegram message
 * (never split into multi-part chunks by `sendTelegramMessage`).
 */
function fitSingleTelegramMessage(
  header: string,
  itemLines: readonly string[],
  maxLength: number = TELEGRAM_SAFE_CHUNK_LIMIT,
): string {
  if (itemLines.length === 0) {
    return header.slice(0, maxLength);
  }

  const fullText = [header, '', ...itemLines].join('\n');
  if (fullText.length <= maxLength) {
    return fullText;
  }

  const included: string[] = [];
  let currentLength = header.length + 1;

  for (let i = 0; i < itemLines.length; i += 1) {
    const remainingIfStoppedHere = itemLines.length - i;
    const line = itemLines[i] ?? '';
    const remainingAfterThis = itemLines.length - (i + 1);
    const overflowFooter =
      remainingAfterThis > 0 ? `\n… and ${String(remainingAfterThis)} more` : '';
    const candidateLength = currentLength + 1 + line.length + overflowFooter.length;

    if (candidateLength > maxLength) {
      const footer = `… and ${String(remainingIfStoppedHere)} more`;
      return [header, '', ...included, footer].join('\n').slice(0, maxLength);
    }

    included.push(line);
    currentLength += 1 + line.length;
  }

  return [header, '', ...included].join('\n').slice(0, maxLength);
}

export function buildPromotionAlertText(
  alerts: readonly PromotionAlertEntry[],
  now: Date = new Date(),
): string {
  const checkedAt = formatBrasiliaTimestamp(now);
  const header = `Finance Manager — promotions summary (${checkedAt} Brasília time)`;
  const itemLines = alerts.map(({ watch }) => formatPromotionSummaryLine(watch));
  return fitSingleTelegramMessage(header, itemLines);
}

export function buildPromotionJobFailureText(error: unknown, now: Date = new Date()): string {
  const checkedAt = formatBrasiliaTimestamp(now);
  const rawMessage = error instanceof Error ? error.message : String(error);
  const safeMessage = rawMessage.trim().slice(0, 500) || 'Unexpected error';
  return [
    `⚠️ Finance Manager — promotion check job failed (${checkedAt} Brasília time)`,
    '',
    `Error: ${safeMessage}`,
  ].join('\n');
}

export function buildPromotionStdoutSummary(
  watches: readonly PromotionWatchDto[],
  now: Date = new Date(),
): string {
  const active = watches.filter((watch) => watch.status === 'ACTIVE');
  if (active.length === 0) {
    return 'No active promotion watches configured.';
  }

  const reached = active.filter((watch) => watch.isTargetReached);
  const checkedAt = formatBrasiliaTimestamp(now);
  const header = `Finance Manager — promotions summary (${checkedAt} Brasília time)`;

  if (reached.length === 0) {
    return [header, '', 'No promotion targets currently reached.'].join('\n');
  }

  const itemLines = reached.map((watch) => formatPromotionSummaryLine(watch));
  return fitSingleTelegramMessage(header, itemLines);
}

async function sendPromotionAlertTelegram(
  alerts: readonly PromotionAlertEntry[],
  now: Date,
  env: NodeJS.ProcessEnv = process.env,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  const text = buildPromotionAlertText(alerts, now);
  await sendTelegramMessage(text, { env, fetchImpl: fetchFn });
  console.log(
    `[promotion-alerts] Telegram accepted the message (${String(alerts.length)} target reached item(s)).`,
  );
}

async function sendPromotionAlertEmail(
  alerts: readonly PromotionAlertEntry[],
  now: Date,
  telegramError: unknown,
  env: NodeJS.ProcessEnv = process.env,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  const rows = alerts
    .map(({ watch }) => {
      const reachedText = watch.currentPrice !== null ? formatCurrency(watch.currentPrice) : 'N/A';
      return `<tr>
        <td style="padding:10px;border-bottom:1px solid #e5e7eb;font-weight:bold">${escapeHtml(watch.name)}</td>
        <td style="padding:10px;border-bottom:1px solid #e5e7eb">${formatCurrency(watch.targetPrice)}</td>
        <td style="padding:10px;border-bottom:1px solid #e5e7eb">${reachedText}</td>
      </tr>`;
    })
    .join('');

  const checkedAt = formatBrasiliaTimestamp(now);
  const telegramErrorMessage =
    telegramError instanceof Error ? telegramError.message : String(telegramError);

  const html = `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#222">
    <h2>Finance Manager — promotions summary</h2>
    <p>Checked ${escapeHtml(checkedAt)} (Brasília time). These tracked products reached your target price:</p>
    <p>Telegram could not deliver this notification, so it is being sent by email instead. Error: ${escapeHtml(telegramErrorMessage)}</p>
    <table style="border-collapse:collapse;width:100%;text-align:left">
      <thead><tr style="background:#f3f4f6">
        <th style="padding:10px">Product</th><th style="padding:10px">Target</th><th style="padding:10px">Reached</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>
  </body></html>`;

  const result = await sendResendEmail({
    subject: '[Finance Manager] Promotions summary (Telegram delivery failed)',
    html,
    env,
    fetchImpl: fetchFn,
  });
  console.log(
    `[promotion-alerts] Resend accepted the email fallback (HTTP ${String(result.status)}).`,
  );
}

export interface PromotionAlertsJobOptions {
  printOnly?: boolean;
  service: PromotionService;
  couponService?: PromotionCouponService;
  env?: NodeJS.ProcessEnv;
  fetchFn?: typeof fetch;
  now?: () => Date;
  log?: (message: string) => void;
  sendErrorEmail?: (jobName: string, error: unknown) => Promise<void>;
}

export interface PromotionAlertsJobSummary {
  checkedCount: number;
  alertedCount: number;
  blockedCount: number;
  errorCount: number;
  suppressedByDailyLimit?: boolean;
  delivery: 'none' | 'stdout' | 'telegram' | 'email-fallback';
  stdoutText?: string;
}

export async function runPromotionPriceAlertsJob(
  options: PromotionAlertsJobOptions,
): Promise<PromotionAlertsJobSummary> {
  const {
    printOnly = false,
    service,
    couponService,
    env = process.env,
    fetchFn = fetch,
    now = () => new Date(),
    sendErrorEmail = sendJobErrorEmail,
  } = options;
  const log =
    options.log ??
    ((message: string) => {
      if (printOnly) {
        console.error(message);
      } else {
        console.log(message);
      }
    });

  const runNow = now();
  const emailState = { fallbackAttempted: false };
  log(`[promotion-alerts] Started at ${runNow.toISOString()}`);

  try {
    if (printOnly) {
      const watches = await service.listWatches();
      const stdoutText = buildPromotionStdoutSummary(watches, runNow);
      return {
        checkedCount: 0,
        alertedCount: watches.filter((watch) => watch.status === 'ACTIVE' && watch.isTargetReached)
          .length,
        blockedCount: watches.filter(
          (watch) => watch.status === 'ACTIVE' && watch.lastFetchStatus === 'BLOCKED',
        ).length,
        errorCount: watches.filter(
          (watch) => watch.status === 'ACTIVE' && watch.lastFetchStatus === 'ERROR',
        ).length,
        delivery: 'stdout',
        stdoutText,
      };
    }

    const results: PromotionCheckResult[] = await service.checkAllActiveWatches();
    const watchBlockedCount = results.filter((entry) => entry.check.status === 'BLOCKED').length;
    const watchErrorCount = results.filter((entry) => entry.check.status === 'ERROR').length;

    const alerts: PromotionAlertEntry[] = results
      .filter(
        (entry): entry is PromotionCheckResult & {
          alertEvaluation: { shouldAlert: true; reason: 'FIRST_DROP' | 'LOWER_PRICE' };
        } =>
          entry.alertEvaluation.shouldAlert &&
          (entry.alertEvaluation.reason === 'FIRST_DROP' ||
            entry.alertEvaluation.reason === 'LOWER_PRICE'),
      )
      .map((entry) => ({
        watch: entry.watch,
        reason: entry.alertEvaluation.reason,
      }));

    let couponBlockedCount = 0;
    let couponErrorCount = 0;

    if (couponService && results.length > 0) {
      const couponSummary = await couponService.syncCouponsForActiveWatches();
      couponBlockedCount = couponSummary.sourceLogs.filter(
        (entry: CouponSourceFetchLog) => entry.status === 'BLOCKED',
      ).length;
      couponErrorCount = couponSummary.sourceLogs.filter(
        (entry: CouponSourceFetchLog) => entry.status === 'ERROR',
      ).length;

      log(
        `[promotion-alerts] Checked ${String(couponSummary.checkedSources)} coupon source(s); found ${String(couponSummary.couponsFound)} store coupon(s); ${String(couponSummary.matchedCount)} plausible match(es); AI=${couponSummary.aiStatus}.`,
      );
      for (const limitation of couponSummary.limitations) {
        log(`[promotion-alerts] Coupon limitation: ${limitation}`);
      }
    }

    const blockedCount = watchBlockedCount + couponBlockedCount;
    const errorCount = watchErrorCount + couponErrorCount;

    log(
      `[promotion-alerts] Checked ${String(results.length)} active watch(es); ${String(alerts.length)} target reached alert(s); ${String(blockedCount)} blocked; ${String(errorCount)} error(s).`,
    );

    if (alerts.length === 0) {
      log('[promotion-alerts] No promotion targets reached; no notification sent.');
      return {
        checkedCount: results.length,
        alertedCount: 0,
        blockedCount,
        errorCount,
        delivery: 'none',
      };
    }

    const deliveryNow = now();
    const latestAlertedAt = await service.getLatestAlertedAt();
    const todaySaoPaulo = getTodaySaoPauloIso(deliveryNow);
    if (latestAlertedAt !== null && getTodaySaoPauloIso(latestAlertedAt) === todaySaoPaulo) {
      log(
        `[promotion-alerts] Daily Telegram summary already sent today (${todaySaoPaulo} Brasília); suppressing additional notification.`,
      );
      return {
        checkedCount: results.length,
        alertedCount: 0,
        blockedCount,
        errorCount,
        suppressedByDailyLimit: true,
        delivery: 'none',
      };
    }

    const delivery = await deliverWithTelegramFallback(
      () => sendPromotionAlertTelegram(alerts, deliveryNow, env, fetchFn),
      async (telegramError) => {
        emailState.fallbackAttempted = true;
        await sendPromotionAlertEmail(alerts, deliveryNow, telegramError, env, fetchFn);
      },
    );

    await service.recordAlertsDelivered(
      alerts.flatMap((entry) =>
        entry.watch.currentPrice !== null
          ? [{ watchId: entry.watch.id, price: entry.watch.currentPrice }]
          : [],
      ),
      deliveryNow,
    );

    if (delivery === 'email-fallback') {
      console.log('[promotion-alerts] Telegram failed; Resend accepted the email fallback.');
    }

    return {
      checkedCount: results.length,
      alertedCount: alerts.length,
      blockedCount,
      errorCount,
      delivery,
    };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.stack ?? error.message : String(error);
    console.error(`[promotion-alerts] Failed at ${new Date().toISOString()}: ${message}`);
    if (!emailState.fallbackAttempted && !printOnly) {
      try {
        await sendTelegramMessage(buildPromotionJobFailureText(error), { env, fetchImpl: fetchFn });
        console.log('[promotion-alerts] Failure alert accepted by Telegram.');
      } catch (telegramError: unknown) {
        const telegramMessage =
          telegramError instanceof Error ? telegramError.message : String(telegramError);
        console.error(
          `[promotion-alerts] Could not send failure alert to Telegram: ${telegramMessage}`,
        );
        try {
          await sendErrorEmail('promotion price alerts', error);
          console.log('[promotion-alerts] Failure email accepted by Resend.');
        } catch (emailError: unknown) {
          const emailMessage =
            emailError instanceof Error ? emailError.message : String(emailError);
          console.error(`[promotion-alerts] Could not send failure email: ${emailMessage}`);
        }
      }
    }
    throw error;
  }
}

if (isDirectExecution(__filename)) {
  void runCronJob({
    jobName: 'promotion price alerts',
    logPrefix: 'promotion-alerts',
    sendErrorEmailOnFailure: false,
    async task(prisma, { printOnly }) {
      const couponService = createPromotionCouponService({ db: prisma });
      const service = createPromotionService({ db: prisma, couponService });
      const summary = await runPromotionPriceAlertsJob({ printOnly, service, couponService });
      if (printOnly && summary.stdoutText) {
        console.log(summary.stdoutText);
      }
    },
  });
}
