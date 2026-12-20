import 'dotenv/config';
import { resolve } from 'node:path';
import { createPrismaClient } from '../lib/create-prisma-client.js';
import { deliverTargetPriceAlerts } from '../services/target-price-alert-delivery-service.js';
import {
  createPromotionCouponService,
  type PromotionCouponService,
} from '../services/promotion-coupon-service.js';
import type {
  CouponSourceFetchLog,
  CouponSyncWatchAlert,
  PromotionCouponMatchDto,
} from '../services/promotion-coupon-types.js';
import {
  createPromotionService,
  type PromotionCheckResult,
  type PromotionService,
  type PromotionWatchDto,
} from '../services/promotion-service.js';
import { sendJobErrorEmail } from './job-error-email.js';

export interface PromotionAlertEntry {
  watch: PromotionWatchDto;
  reason: 'FIRST_DROP' | 'LOWER_PRICE';
}

export interface PromotionCheckIssueEntry {
  watch: PromotionWatchDto;
  status: 'BLOCKED' | 'ERROR';
  errorMessage: string | null;
}

export interface PromotionCouponSourceIssueEntry {
  source: CouponSourceFetchLog['source'];
  target: string;
  status: 'BLOCKED' | 'ERROR';
  errorMessage: string | null;
}

const TELEGRAM_SAFE_CHUNK_LIMIT = 3_800;

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatCurrency(value: number): string {
  return value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function formatStoreLabel(store: PromotionWatchDto['store']): string {
  if (store === 'AMAZON_BR') return 'Amazon BR';
  if (store === 'MAGALU') return 'Magalu';
  return 'Other';
}

function formatCouponSourceLabel(source: PromotionCouponMatchDto['source']): string {
  if (source === 'MELHORES_CARTOES') return 'Melhores Cartões';
  if (source === 'PELANDO') return 'Pelando';
  return 'Product page';
}

function formatCouponLineBlock(entry: CouponSyncWatchAlert): string[] {
  const { coupon } = entry;
  const codePart = coupon.code ? `Code: ${coupon.code}` : 'Link / on-page coupon';
  const estPart =
    coupon.estimatedPrice !== null
      ? `Est. ${formatCurrency(coupon.estimatedPrice)}${coupon.reachesTarget ? ' (reaches target!)' : ''}`
      : 'Est. price N/A';
  const currentPart =
    entry.watchCurrentPrice !== null
      ? `current ${formatCurrency(entry.watchCurrentPrice)}, target ${formatCurrency(entry.watchTargetPrice)}`
      : `target ${formatCurrency(entry.watchTargetPrice)}`;
  const lines = [
    `• ${entry.watchName} [${formatStoreLabel(entry.watchStore)}] — ${codePart} (${formatCouponSourceLabel(coupon.source)})`,
    `  ${coupon.title}`,
    `  ${estPart} (${currentPart}) — verify at checkout`,
  ];
  if (coupon.aiReason) {
    lines.push(`  Note: ${coupon.aiReason}`);
  }
  lines.push(`  Product: ${entry.watchUrl}`);
  if (coupon.sourceUrl !== entry.watchUrl) {
    lines.push(`  Coupon: ${coupon.sourceUrl}`);
  }
  return lines;
}

function formatCouponSourceIssueBlock(issue: PromotionCouponSourceIssueEntry): string[] {
  const label = issue.source === 'MELHORES_CARTOES' ? 'Melhores Cartões' : 'Pelando';
  const details = issue.errorMessage ? ` — ${issue.errorMessage}` : '';
  return [`• ${label} (${issue.target}): ${issue.status}${details}`];
}

function formatBrasiliaTimestamp(date: Date = new Date()): string {
  return date.toLocaleString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    dateStyle: 'short',
    timeStyle: 'short',
  });
}

function formatIssueLineBlock(issue: PromotionCheckIssueEntry): string[] {
  const details = issue.errorMessage ? ` — ${issue.errorMessage}` : '';
  return [
    `• ${issue.watch.name} [${formatStoreLabel(issue.watch.store)}]: ${issue.status}${details}`,
    `  ${issue.watch.url}`,
  ];
}

function chunkTelegramMessage(text: string, maxLength: number = TELEGRAM_SAFE_CHUNK_LIMIT): string[] {
  if (text.length <= maxLength) return [text];

  const lines = text.split('\n');
  const chunks: string[] = [];
  let current = '';

  for (const rawLine of lines) {
    let line = rawLine;
    while (line.length > maxLength) {
      if (current) {
        chunks.push(current);
        current = '';
      }
      chunks.push(line.slice(0, maxLength));
      line = line.slice(maxLength);
    }

    const candidate = current ? `${current}\n${line}` : line;
    if (candidate.length > maxLength) {
      if (current) chunks.push(current);
      current = line;
    } else {
      current = candidate;
    }
  }

  if (current || chunks.length === 0) {
    chunks.push(current);
  }

  if (chunks.length === 1) return chunks;
  return chunks.map((chunk, idx) => `(${String(idx + 1)}/${String(chunks.length)})\n${chunk}`);
}

export function buildPromotionAlertText(
  alerts: PromotionAlertEntry[],
  issues: PromotionCheckIssueEntry[] = [],
  now: Date = new Date(),
  couponAlerts: CouponSyncWatchAlert[] = [],
  couponSourceIssues: PromotionCouponSourceIssueEntry[] = [],
): string {
  const checkedAt = formatBrasiliaTimestamp(now);
  const lines: string[] = [];

  if (alerts.length > 0) {
    lines.push(
      `Finance Manager — promotion price alert (${checkedAt} Brasília time)`,
      ...alerts.flatMap(({ watch, reason }) => {
        const priceText = watch.currentPrice !== null ? formatCurrency(watch.currentPrice) : 'N/A';
        const badge = reason === 'LOWER_PRICE' ? 'New lower price!' : 'Target price reached!';
        return [
          '',
          `${watch.name} [${formatStoreLabel(watch.store)}]`,
          `${badge} Now ${priceText} (target ${formatCurrency(watch.targetPrice)})`,
          watch.url,
        ];
      }),
    );
  } else if (couponAlerts.length > 0) {
    lines.push(`🏷️ Finance Manager — possible coupons found (${checkedAt} Brasília time)`);
  } else {
    lines.push(`⚠️ Finance Manager — promotion check errors (${checkedAt} Brasília time)`);
  }

  if (couponAlerts.length > 0) {
    lines.push(
      '',
      alerts.length > 0
        ? `🏷️ Possible coupons (${String(couponAlerts.length)} — unverified at checkout):`
        : `Possible coupons (${String(couponAlerts.length)} — unverified at checkout):`,
      ...couponAlerts.flatMap((entry) => formatCouponLineBlock(entry)),
    );
  }

  const totalIssues = issues.length + couponSourceIssues.length;
  if (totalIssues > 0) {
    lines.push(
      '',
      alerts.length > 0 || couponAlerts.length > 0
        ? `⚠️ Check errors / blocked (${String(totalIssues)}):`
        : `Check errors / blocked (${String(totalIssues)}):`,
      ...issues.flatMap((issue) => formatIssueLineBlock(issue)),
      ...couponSourceIssues.flatMap((issue) => formatCouponSourceIssueBlock(issue)),
    );
  }

  return lines.join('\n');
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
  watches: PromotionWatchDto[],
  now: Date = new Date(),
): string {
  const active = watches.filter((watch) => watch.status === 'ACTIVE');
  if (active.length === 0) {
    return 'No active promotion watches configured.';
  }

  const reached = active.filter((watch) => watch.isTargetReached);
  const blockedOrFailed = active.filter(
    (watch) => watch.lastFetchStatus === 'BLOCKED' || watch.lastFetchStatus === 'ERROR',
  );
  const checkedAt = formatBrasiliaTimestamp(now);

  const lines = [`Finance Manager — promotions status (${checkedAt} Brasília time)`];

  if (reached.length === 0) {
    lines.push('', `No promotion targets currently reached (${String(active.length)} active watch(es)).`);
  } else {
    lines.push('', `Target reached (${String(reached.length)}/${String(active.length)}):`);
    for (const watch of reached) {
      const priceText = watch.currentPrice !== null ? formatCurrency(watch.currentPrice) : 'N/A';
      lines.push(
        '',
        `• ${watch.name} [${formatStoreLabel(watch.store)}]`,
        `  Now ${priceText} (target ${formatCurrency(watch.targetPrice)})`,
        `  ${watch.url}`,
      );
    }
  }

  const watchesWithCoupons = active.filter((watch) => watch.coupons.length > 0);
  if (watchesWithCoupons.length > 0) {
    lines.push('', `Possible coupons (${String(watchesWithCoupons.length)} product(s)):`);
    for (const watch of watchesWithCoupons) {
      const couponLabels = watch.coupons.slice(0, 3).map((coupon) => {
        const code = coupon.code ?? 'link/page';
        const est = coupon.estimatedPrice !== null ? ` -> est. ${formatCurrency(coupon.estimatedPrice)}` : '';
        return `${code}${est}`;
      });
      lines.push(`• ${watch.name}: ${couponLabels.join('; ')}`);
    }
  }

  if (blockedOrFailed.length > 0) {
    lines.push('', `Unavailable / blocked (${String(blockedOrFailed.length)}):`);
    for (const watch of blockedOrFailed) {
      lines.push(
        `• ${watch.name} [${formatStoreLabel(watch.store)}]: ${watch.lastFetchStatus}${watch.lastFetchError ? ` — ${watch.lastFetchError}` : ''}`,
      );
    }
  }

  return lines.join('\n');
}

async function sendTelegramText(
  text: string,
  env: NodeJS.ProcessEnv = process.env,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  const botToken = env['TELEGRAM_BOT_TOKEN'];
  const chatId = env['TELEGRAM_CHAT_ID'];
  if (!botToken && !chatId) {
    throw new Error('Telegram is not configured');
  }
  if (!botToken || !chatId) {
    throw new Error('TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID must both be configured');
  }

  const chunks = chunkTelegramMessage(text);
  for (const chunk of chunks) {
    let response: Response;
    try {
      response = await fetchFn(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text: chunk,
          disable_web_page_preview: true,
        }),
      });
    } catch {
      // Never include fetch errors here: they can contain the token-bearing request URL.
      throw new Error('Telegram request failed before receiving a response');
    }

    if (!response.ok) {
      throw new Error(`Telegram message failed (HTTP ${String(response.status)})`);
    }
  }
}

async function sendPromotionAlertTelegram(
  alerts: PromotionAlertEntry[],
  issues: PromotionCheckIssueEntry[],
  couponAlerts: CouponSyncWatchAlert[],
  couponSourceIssues: PromotionCouponSourceIssueEntry[],
  env: NodeJS.ProcessEnv = process.env,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  const text = buildPromotionAlertText(alerts, issues, new Date(), couponAlerts, couponSourceIssues);
  await sendTelegramText(text, env, fetchFn);
  console.log(
    `[promotion-alerts] Telegram accepted the message (${String(alerts.length)} price alert(s), ${String(couponAlerts.length)} coupon alert(s), ${String(issues.length + couponSourceIssues.length)} issue(s)).`,
  );
}

async function sendPromotionAlertEmail(
  alerts: PromotionAlertEntry[],
  issues: PromotionCheckIssueEntry[],
  couponAlerts: CouponSyncWatchAlert[],
  couponSourceIssues: PromotionCouponSourceIssueEntry[],
  telegramError: unknown,
  env: NodeJS.ProcessEnv = process.env,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  const recipient = env['BACKUP_NOTIFY_EMAIL'];
  const sender = env['BACKUP_FROM_EMAIL'];
  const apiKey = env['RESEND_API_KEY'];
  if (!recipient || !sender || !apiKey) {
    throw new Error('BACKUP_NOTIFY_EMAIL, BACKUP_FROM_EMAIL, and RESEND_API_KEY must be configured');
  }

  const rows = alerts
    .map(({ watch, reason }) => {
      const priceText = watch.currentPrice !== null ? formatCurrency(watch.currentPrice) : 'N/A';
      const label = reason === 'LOWER_PRICE' ? 'New lower price' : 'Target reached';
      return `<tr>
        <td style="padding:10px;border-bottom:1px solid #e5e7eb">
          <a href="${escapeHtml(watch.url)}" style="color:#2563eb;text-decoration:none;font-weight:bold">${escapeHtml(watch.name)}</a>
          <div style="color:#6b7280;font-size:12px">${escapeHtml(formatStoreLabel(watch.store))} — ${escapeHtml(label)}</div>
        </td>
        <td style="padding:10px;border-bottom:1px solid #e5e7eb">${priceText}</td>
        <td style="padding:10px;border-bottom:1px solid #e5e7eb">${formatCurrency(watch.targetPrice)}</td>
      </tr>`;
    })
    .join('');

  const couponRows = couponAlerts
    .map((entry) => {
      const { coupon } = entry;
      const codeText = coupon.code ? `<code>${escapeHtml(coupon.code)}</code>` : 'Link / on-page';
      const estText =
        coupon.estimatedPrice !== null ? formatCurrency(coupon.estimatedPrice) : 'N/A';
      return `<tr>
        <td style="padding:10px;border-bottom:1px solid #e5e7eb">
          <a href="${escapeHtml(entry.watchUrl)}" style="color:#2563eb;text-decoration:none;font-weight:bold">${escapeHtml(entry.watchName)}</a>
          <div style="color:#6b7280;font-size:12px">${escapeHtml(formatStoreLabel(entry.watchStore))} · ${escapeHtml(formatCouponSourceLabel(coupon.source))}</div>
          ${coupon.aiReason ? `<div style="color:#374151;font-size:12px">${escapeHtml(coupon.aiReason)}</div>` : ''}
        </td>
        <td style="padding:10px;border-bottom:1px solid #e5e7eb">
          <div><strong>${codeText}</strong></div>
          <div style="color:#6b7280;font-size:12px"><a href="${escapeHtml(coupon.sourceUrl)}" style="color:#2563eb">${escapeHtml(coupon.title)}</a></div>
        </td>
        <td style="padding:10px;border-bottom:1px solid #e5e7eb">${estText}</td>
      </tr>`;
    })
    .join('');

  const issueRows = [
    ...issues.map(
      ({ watch, status, errorMessage }) => `<tr>
        <td style="padding:10px;border-bottom:1px solid #e5e7eb">
          <a href="${escapeHtml(watch.url)}" style="color:#2563eb;text-decoration:none;font-weight:bold">${escapeHtml(watch.name)}</a>
          <div style="color:#6b7280;font-size:12px">${escapeHtml(formatStoreLabel(watch.store))}</div>
        </td>
        <td style="padding:10px;border-bottom:1px solid #e5e7eb;color:#b45309;font-weight:bold">${escapeHtml(status)}</td>
        <td style="padding:10px;border-bottom:1px solid #e5e7eb">${escapeHtml(errorMessage ?? 'Check failed')}</td>
      </tr>`,
    ),
    ...couponSourceIssues.map(
      ({ source, target, status, errorMessage }) => `<tr>
        <td style="padding:10px;border-bottom:1px solid #e5e7eb">
          <strong>${escapeHtml(source === 'MELHORES_CARTOES' ? 'Melhores Cartões' : 'Pelando')}</strong>
          <div style="color:#6b7280;font-size:12px">${escapeHtml(target)}</div>
        </td>
        <td style="padding:10px;border-bottom:1px solid #e5e7eb;color:#b45309;font-weight:bold">${escapeHtml(status)}</td>
        <td style="padding:10px;border-bottom:1px solid #e5e7eb">${escapeHtml(errorMessage ?? 'Coupon source check failed')}</td>
      </tr>`,
    ),
  ].join('');

  const totalIssues = issues.length + couponSourceIssues.length;
  const checkedAt = formatBrasiliaTimestamp();
  const telegramErrorMessage =
    telegramError instanceof Error ? telegramError.message : String(telegramError);

  const heading =
    alerts.length > 0 && totalIssues > 0
      ? 'Finance Manager — promotion price alert &amp; check errors'
      : alerts.length > 0
        ? 'Finance Manager — promotion price alert'
        : couponAlerts.length > 0
          ? 'Finance Manager — possible coupons found'
          : 'Finance Manager — promotion check errors';

  const subject =
    alerts.length > 0 && totalIssues > 0
      ? '[Finance Manager] Promotion price alert & check errors (Telegram delivery failed)'
      : alerts.length > 0
        ? '[Finance Manager] Promotion price alert (Telegram delivery failed)'
        : couponAlerts.length > 0
          ? '[Finance Manager] Possible promotion coupons found (Telegram delivery failed)'
          : '[Finance Manager] Promotion check errors (Telegram delivery failed)';

  const intro =
    alerts.length > 0
      ? `Checked ${escapeHtml(checkedAt)} (Brasília time). These tracked products reached your target price:`
      : couponAlerts.length > 0
        ? `Checked ${escapeHtml(checkedAt)} (Brasília time). Possible coupons were found for your tracked products (verify eligibility at checkout):`
        : `Checked ${escapeHtml(checkedAt)} (Brasília time). One or more active promotion checks failed or were blocked:`;

  const alertsSection =
    alerts.length > 0
      ? `<table style="border-collapse:collapse;width:100%;text-align:left">
          <thead><tr style="background:#f3f4f6">
            <th style="padding:10px">Product</th><th style="padding:10px">Price now</th><th style="padding:10px">Target</th>
          </tr></thead>
          <tbody>${rows}</tbody>
        </table>`
      : '';

  const couponsSection =
    couponAlerts.length > 0
      ? `${alerts.length > 0 ? '<h3 style="margin-top:20px">Possible coupons (unverified at checkout)</h3>' : ''}
        <table style="border-collapse:collapse;width:100%;text-align:left">
          <thead><tr style="background:#ecfdf5">
            <th style="padding:10px">Product</th><th style="padding:10px">Coupon</th><th style="padding:10px">Est. price</th>
          </tr></thead>
          <tbody>${couponRows}</tbody>
        </table>`
      : '';

  const issuesSection =
    totalIssues > 0
      ? `${alerts.length > 0 || couponAlerts.length > 0 ? '<h3 style="margin-top:20px;color:#b45309">Check errors / blocked</h3>' : ''}
        <table style="border-collapse:collapse;width:100%;text-align:left">
          <thead><tr style="background:#fef3c7">
            <th style="padding:10px">Item</th><th style="padding:10px">Status</th><th style="padding:10px">Details</th>
          </tr></thead>
          <tbody>${issueRows}</tbody>
        </table>`
      : '';

  const cooldownNote =
    alerts.length > 0
      ? '<p style="color:#6b7280;font-size:12px">You will only be alerted again for an item if its price drops further or rebounds above target first.</p>'
      : '';

  const html = `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#222">
    <h2>${heading}</h2>
    <p>${intro}</p>
    <p>Telegram could not deliver this notification, so it is being sent by email instead. Error: ${escapeHtml(telegramErrorMessage)}</p>
    ${alertsSection}
    ${couponsSection}
    ${issuesSection}
    ${cooldownNote}
  </body></html>`;

  const response = await fetchFn('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: `Finance Manager <${sender}>`,
      to: [recipient],
      subject,
      html,
    }),
  });

  if (!response.ok) {
    const details = await response.text();
    throw new Error(`Resend email failed (HTTP ${String(response.status)}): ${details}`);
  }
  console.log(`[promotion-alerts] Resend accepted the email fallback (HTTP ${String(response.status)}).`);
}

export interface PromotionAlertsJobOptions {
  printOnly?: boolean;
  service: PromotionService;
  couponService?: PromotionCouponService;
  env?: NodeJS.ProcessEnv;
  fetchFn?: typeof fetch;
  log?: (message: string) => void;
  sendErrorEmail?: (jobName: string, error: unknown) => Promise<void>;
}

export interface PromotionAlertsJobSummary {
  checkedCount: number;
  alertedCount: number;
  couponAlertsCount: number;
  blockedCount: number;
  errorCount: number;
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

  const emailState = { fallbackAttempted: false };
  log(`[promotion-alerts] Started at ${new Date().toISOString()}`);

  try {
    if (printOnly) {
      const watches = await service.listWatches();
      const stdoutText = buildPromotionStdoutSummary(watches);
      return {
        checkedCount: 0,
        alertedCount: watches.filter((watch) => watch.isTargetReached).length,
        couponAlertsCount: watches.reduce((acc, watch) => acc + watch.coupons.length, 0),
        blockedCount: watches.filter((watch) => watch.status === 'ACTIVE' && watch.lastFetchStatus === 'BLOCKED').length,
        errorCount: watches.filter((watch) => watch.status === 'ACTIVE' && watch.lastFetchStatus === 'ERROR').length,
        delivery: 'stdout',
        stdoutText,
      };
    }

    const results: PromotionCheckResult[] = await service.checkAllActiveWatches();
    const issues: PromotionCheckIssueEntry[] = results
      .filter(
        (entry): entry is PromotionCheckResult & {
          check: { status: 'BLOCKED' | 'ERROR' };
        } => entry.check.status === 'BLOCKED' || entry.check.status === 'ERROR',
      )
      .map((entry) => ({
        watch: entry.watch,
        status: entry.check.status,
        errorMessage: entry.check.errorMessage,
      }));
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

    let couponAlerts: CouponSyncWatchAlert[] = [];
    let couponSourceIssues: PromotionCouponSourceIssueEntry[] = [];

    if (couponService && results.length > 0) {
      const couponSummary = await couponService.syncCouponsForActiveWatches();
      couponAlerts = couponSummary.unnotifiedMatches;
      couponSourceIssues = couponSummary.sourceLogs
        .filter(
          (entry): entry is CouponSourceFetchLog & { status: 'BLOCKED' | 'ERROR' } =>
            entry.status === 'BLOCKED' || entry.status === 'ERROR',
        )
        .map((entry) => ({
          source: entry.source,
          target: entry.target,
          status: entry.status,
          errorMessage: entry.errorMessage,
        }));

      log(
        `[promotion-alerts] Checked ${String(couponSummary.checkedSources)} coupon source(s); found ${String(couponSummary.couponsFound)} store coupon(s); ${String(couponSummary.matchedCount)} plausible match(es) (${String(couponAlerts.length)} unnotified); AI=${couponSummary.aiStatus}.`,
      );
      for (const limitation of couponSummary.limitations) {
        log(`[promotion-alerts] Coupon limitation: ${limitation}`);
      }
    }

    const blockedCount =
      issues.filter((issue) => issue.status === 'BLOCKED').length +
      couponSourceIssues.filter((issue) => issue.status === 'BLOCKED').length;
    const errorCount =
      issues.filter((issue) => issue.status === 'ERROR').length +
      couponSourceIssues.filter((issue) => issue.status === 'ERROR').length;

    log(
      `[promotion-alerts] Checked ${String(results.length)} active watch(es); ${String(alerts.length)} price alert(s); ${String(couponAlerts.length)} coupon alert(s); ${String(blockedCount)} blocked; ${String(errorCount)} error(s).`,
    );

    if (alerts.length === 0 && couponAlerts.length === 0 && issues.length === 0 && couponSourceIssues.length === 0) {
      log('[promotion-alerts] No new promotion alerts, coupons, or check errors; no notification sent.');
      return {
        checkedCount: results.length,
        alertedCount: 0,
        couponAlertsCount: 0,
        blockedCount: 0,
        errorCount: 0,
        delivery: 'none',
      };
    }

    const delivery = await deliverTargetPriceAlerts(
      () => sendPromotionAlertTelegram(alerts, issues, couponAlerts, couponSourceIssues, env, fetchFn),
      async (telegramError) => {
        emailState.fallbackAttempted = true;
        await sendPromotionAlertEmail(
          alerts,
          issues,
          couponAlerts,
          couponSourceIssues,
          telegramError,
          env,
          fetchFn,
        );
      },
    );

    if (alerts.length > 0) {
      await service.recordAlertsDelivered(
        alerts.flatMap((entry) =>
          entry.watch.currentPrice !== null
            ? [{ watchId: entry.watch.id, price: entry.watch.currentPrice }]
            : [],
        ),
      );
    }

    if (couponService && couponAlerts.length > 0) {
      await couponService.markCouponsNotified(couponAlerts.map((entry) => entry.coupon.id));
    }

    if (delivery === 'email-fallback') {
      console.log('[promotion-alerts] Telegram failed; Resend accepted the email fallback.');
    }

    return {
      checkedCount: results.length,
      alertedCount: alerts.length,
      couponAlertsCount: couponAlerts.length,
      blockedCount,
      errorCount,
      delivery,
    };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.stack ?? error.message : String(error);
    console.error(`[promotion-alerts] Failed at ${new Date().toISOString()}: ${message}`);
    if (!emailState.fallbackAttempted && !printOnly) {
      try {
        await sendTelegramText(buildPromotionJobFailureText(error), env, fetchFn);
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

async function main(): Promise<void> {
  const prisma = createPrismaClient();
  const printOnly = process.argv.includes('--stdout');
  try {
    const couponService = createPromotionCouponService({ db: prisma });
    const service = createPromotionService({ db: prisma, couponService });
    const summary = await runPromotionPriceAlertsJob({ printOnly, service, couponService });
    if (printOnly && summary.stdoutText) {
      console.log(summary.stdoutText);
    }
  } finally {
    await prisma.$disconnect();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(__filename)) {
  main().catch((error: unknown) => {
    console.error('Promotion alert job failed:', error);
    process.exitCode = 1;
  });
}
