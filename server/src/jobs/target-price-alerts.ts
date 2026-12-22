import 'dotenv/config';
import { isDirectExecution, runCronJob } from '../lib/cron-runner.js';
import { formatBrasiliaTimestamp } from '../lib/date.js';
import {
  deliverWithTelegramFallback,
  sendJobErrorEmail,
  sendResendEmail,
  sendTelegramMessage,
} from '../lib/notifications.js';
import { escapeHtml, formatCurrencyBrl } from '../lib/text.js';
import { fetchQuotes } from '../services/yahoo-finance-quote-service.js';
import { findReachedTargetAlerts } from '../services/target-price-alert-service.js';

function buildTargetAlertText(alerts: ReturnType<typeof findReachedTargetAlerts>): string {
  const checkedAt = formatBrasiliaTimestamp();
  return [
    `Finance Manager — price target alert (${checkedAt} Brasília time)`,
    ...alerts.flatMap((alert) => [
      '',
      `${alert.ticker}: price now ${formatCurrencyBrl(alert.currentPrice)}`,
      ...alert.reached.map((action) => {
        const target = action === 'SELL' ? alert.sellTarget : alert.buyTarget;
        const label = action === 'SELL' ? 'Sell target reached' : 'Buy target reached';
        return `${label}: ${target !== null ? formatCurrencyBrl(target) : 'N/A'}`;
      }),
    ]),
  ].join('\n');
}

async function sendTargetAlertEmail(
  alerts: ReturnType<typeof findReachedTargetAlerts>,
  telegramError: unknown,
): Promise<void> {
  const rows = alerts
    .map((alert) => {
      const actions = alert.reached
        .map((action) => {
          const target = action === 'SELL' ? alert.sellTarget : alert.buyTarget;
          const label = action === 'SELL' ? 'Sell target reached' : 'Buy target reached';
          return `<div><strong>${label}:</strong> ${target !== null ? formatCurrencyBrl(target) : 'N/A'}</div>`;
        })
        .join('');

      return `<tr>
        <td style="padding:10px;border-bottom:1px solid #e5e7eb">${escapeHtml(alert.ticker)}</td>
        <td style="padding:10px;border-bottom:1px solid #e5e7eb">${formatCurrencyBrl(alert.currentPrice)}</td>
        <td style="padding:10px;border-bottom:1px solid #e5e7eb">${actions}</td>
      </tr>`;
    })
    .join('');

  const checkedAt = formatBrasiliaTimestamp();
  const telegramErrorMessage =
    telegramError instanceof Error ? telegramError.message : String(telegramError);
  const html = `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#222">
    <h2>Finance Manager — price target alert</h2>
    <p>Checked ${escapeHtml(checkedAt)} (Brasília time). These active investments reached a target:</p>
    <p>Telegram could not deliver this alert, so it is being sent by email instead. Error: ${escapeHtml(telegramErrorMessage)}</p>
    <table style="border-collapse:collapse;width:100%;text-align:left">
      <thead><tr style="background:#f3f4f6">
        <th style="padding:10px">Ticker</th><th style="padding:10px">Price now</th><th style="padding:10px">Target</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <p style="color:#6b7280;font-size:12px">This alert repeats on each scheduled check while a target remains reached.</p>
  </body></html>`;

  const result = await sendResendEmail({
    subject: '[Finance Manager] Price target alert (Telegram delivery failed)',
    html,
  });
  console.log(
    `[target-alerts] Resend accepted the email (HTTP ${String(result.status)}${result.id ? `, id ${result.id}` : ''}).`,
  );
}

if (isDirectExecution(__filename)) {
  void runCronJob({
    jobName: 'price target alerts',
    logPrefix: 'target-alerts',
    // Handles its own failure email inside the task to avoid double-sending after fallback failure.
    sendErrorEmailOnFailure: false,
    async task(prisma, { printOnly, log }) {
      const startedAt = new Date();
      const emailState = { failureEmailAttempted: false };
      log(`[target-alerts] Started at ${startedAt.toISOString()}`);

      try {
        const rows = await prisma.investment.findMany({
          where: {
            archivedAt: null,
            OR: [{ targetSellPrice: { not: null } }, { targetBuyPrice: { not: null } }],
          },
          select: {
            ticker: true,
            displayName: true,
            type: true,
            targetSellPrice: true,
            targetBuyPrice: true,
            currentValue: true,
            treasuryProduct: { select: { name: true } },
          },
        });

        const stockTickers = rows.filter((row) => row.type === 'STOCK').map((row) => row.ticker);
        const quotes = stockTickers.length > 0 ? await fetchQuotes(stockTickers) : new Map();
        const missingQuotes = stockTickers.filter(
          (ticker) => quotes.get(ticker) === null || quotes.get(ticker) === undefined,
        );
        log(
          `[target-alerts] Found ${String(rows.length)} active investment(s) with targets; fetched ${String(stockTickers.length)} stock quote(s).`,
        );
        if (missingQuotes.length > 0) {
          console.warn(`[target-alerts] No quote available for: ${missingQuotes.join(', ')}`);
        }

        const alerts = findReachedTargetAlerts(
          rows.map((row) => ({
            ticker:
              row.type !== 'STOCK'
                ? (row.displayName ?? row.treasuryProduct?.name ?? row.ticker)
                : row.ticker,
            type: row.type,
            currentValue: row.currentValue?.toNumber() ?? null,
            targetSellPrice: row.targetSellPrice?.toNumber() ?? null,
            targetBuyPrice: row.targetBuyPrice?.toNumber() ?? null,
          })),
          quotes,
        );

        if (printOnly) {
          console.log(
            alerts.length === 0
              ? 'No price targets are currently reached.'
              : buildTargetAlertText(alerts),
          );
          return;
        }

        if (alerts.length === 0) {
          log('[target-alerts] No active buy or sell targets were reached; no notification sent.');
          return;
        }

        for (const alert of alerts) {
          log(
            `[target-alerts] ${alert.ticker}: price ${formatCurrencyBrl(alert.currentPrice)}; reached ${alert.reached
              .map((action) => {
                const target = action === 'SELL' ? alert.sellTarget : alert.buyTarget;
                return `${action} ${target !== null ? formatCurrencyBrl(target) : 'N/A'}`;
              })
              .join(', ')}.`,
          );
        }

        const delivery = await deliverWithTelegramFallback(
          async () => {
            await sendTelegramMessage(buildTargetAlertText(alerts));
            console.log(
              `[target-alerts] Telegram accepted the message for ${String(alerts.length)} investment(s).`,
            );
          },
          async (telegramError) => {
            emailState.failureEmailAttempted = true;
            await sendTargetAlertEmail(alerts, telegramError);
          },
        );
        if (delivery === 'email-fallback') {
          console.log('[target-alerts] Telegram failed; Resend accepted the email fallback.');
        }
      } catch (error: unknown) {
        if (!emailState.failureEmailAttempted) {
          try {
            await sendJobErrorEmail('price target alerts', error);
            console.log('[target-alerts] Failure email accepted by Resend.');
          } catch (emailError: unknown) {
            const emailMessage =
              emailError instanceof Error ? emailError.message : String(emailError);
            console.error(`[target-alerts] Could not send failure email: ${emailMessage}`);
          }
        }
        throw error;
      }
    },
  });
}
