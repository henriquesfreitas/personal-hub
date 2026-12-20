import type {
  CorporateEventRunStatus,
  CorporateEventType,
} from '../../generated/prisma/client.js';
import type { CorporateEventSuggestedAction } from '../../types/corporate-event.js';
import {
  chunkTelegramMessage,
  sendTelegramMessage,
  type SendTelegramOptions,
} from '../concursos/concurso-notification-service.js';
import { deliverTargetPriceAlerts } from '../target-price-alert-delivery-service.js';

export interface NotifiableCorporateEvent {
  id: string;
  ticker: string;
  type: CorporateEventType;
  title: string;
  summary: string;
  eventDate: Date | null;
  sourceName: string;
  sourceUrl: string | null;
  suggestedAction: CorporateEventSuggestedAction | null;
}

export interface CorporateEventNotificationPayload {
  runStatus: CorporateEventRunStatus;
  pendingEvents: readonly NotifiableCorporateEvent[];
  limitations: readonly string[];
  errorMessage: string | null;
  checkedAt?: Date;
  domain?: string | undefined;
}

export interface DeliverCorporateEventNotificationsOptions extends SendTelegramOptions {
  allowEmailFallback?: boolean;
  sendEmailImpl?: (subject: string, html: string) => Promise<void>;
}

export interface DeliverCorporateEventNotificationsResult {
  attempted: boolean;
  notified: boolean;
  channel: 'telegram' | 'email-fallback' | null;
  error: string | null;
}

const EVENT_TYPE_LABELS_PT: Record<CorporateEventType, string> = {
  SPLIT: 'Desdobramento',
  REVERSE_SPLIT: 'Grupamento',
  BONUS: 'Bonificação',
  INCORPORATION: 'Incorporação',
  TICKER_CHANGE: 'Mudança de Ticker',
  VOTING: 'Assembleia / Votação',
  MATERIAL_FACT: 'Fato Relevante',
  SUBSCRIPTION: 'Subscrição',
  SPIN_OFF: 'Cisão',
  OPA_DELISTING: 'OPA / Deslistagem',
  AMORTIZATION: 'Amortização',
  OTHER: 'Evento Corporativo',
};

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatDatePtBr(date: Date | null): string | null {
  if (!date) return null;
  const iso = date.toISOString().slice(0, 10);
  const [year, month, day] = iso.split('-');
  return day && month && year ? `${day}/${month}/${year}` : iso;
}

function describeSuggestedAction(action: CorporateEventSuggestedAction | null): string | null {
  if (!action) return null;
  const parts: string[] = [];

  if (action.orderType === 'SPLIT' && action.splitFactor !== null) {
    parts.push(`Ordem SPLIT fator ${String(action.splitFactor)}`);
  } else if (action.orderType === 'BONUS') {
    const qtyText = action.bonusQuantity !== null ? `${String(action.bonusQuantity)} ações` : 'qtd a revisar';
    const costText =
      action.bonusUnitCost !== null
        ? `a R$ ${action.bonusUnitCost.toFixed(2)}`
        : '(preencher custo IRPF)';
    parts.push(`Ordem BONUS ${qtyText} ${costText}`);
  }

  if (action.adjustTargets && action.targetFactor !== null) {
    parts.push(`Ajustar alvos (fator ${String(action.targetFactor)})`);
  }

  if (action.renameTicker && action.newTicker) {
    parts.push(`Renomear para ${action.newTicker}`);
  }

  if (action.alreadyAppliedOrderId) {
    parts.push('⚠️ Ordem semelhante já existe (±5 dias)');
  }

  return parts.length > 0 ? parts.join(' + ') : 'Salvar comentário no ativo';
}

export function shouldSendCorporateEventNotification(
  payload: CorporateEventNotificationPayload,
): boolean {
  return (
    payload.pendingEvents.length > 0 ||
    payload.runStatus === 'FAILED' ||
    payload.runStatus === 'PARTIAL'
  );
}

export function buildCorporateEventNotificationText(
  payload: CorporateEventNotificationPayload,
): string {
  const checkedAt = (payload.checkedAt ?? new Date()).toLocaleString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    dateStyle: 'short',
    timeStyle: 'short',
  });
  const domain = (payload.domain ?? process.env['DOMAIN'] ?? '').trim();

  const lines: string[] = [];
  if (payload.runStatus === 'FAILED') {
    lines.push(`⚠️ Finance Manager — Monitor de Eventos Corporativos FALHOU (${checkedAt} Brasília)`);
  } else if (payload.runStatus === 'PARTIAL') {
    lines.push(
      `⚠️ Finance Manager — Eventos Corporativos (${checkedAt} Brasília — com limitações)`,
    );
  } else {
    lines.push(`📢 Finance Manager — Eventos Corporativos (${checkedAt} Brasília)`);
  }

  if (payload.pendingEvents.length > 0) {
    const byTicker = new Map<string, NotifiableCorporateEvent[]>();
    for (const event of payload.pendingEvents) {
      const list = byTicker.get(event.ticker) ?? [];
      list.push(event);
      byTicker.set(event.ticker, list);
    }

    lines.push(
      '',
      `🔔 ${String(payload.pendingEvents.length)} evento(s) pendente(s) de revisão em ${String(byTicker.size)} ativo(s):`,
    );

    for (const [ticker, tickerEvents] of byTicker.entries()) {
      lines.push('', `📌 ${ticker}`);
      for (const event of tickerEvents) {
        const typeLabel = EVENT_TYPE_LABELS_PT[event.type];
        const dateLabel = formatDatePtBr(event.eventDate);
        lines.push(`• [${typeLabel}]${dateLabel ? ` (${dateLabel})` : ''} ${event.title}`);
        if (event.summary) {
          lines.push(`  ${event.summary.slice(0, 260)}`);
        }
        const actionDesc = describeSuggestedAction(event.suggestedAction);
        if (actionDesc) {
          lines.push(`  Sugestão: ${actionDesc}`);
        }
        if (event.sourceUrl) {
          lines.push(`  Fonte (${event.sourceName}): ${event.sourceUrl}`);
        } else {
          lines.push(`  Fonte: ${event.sourceName}`);
        }
      }
    }

    if (domain) {
      lines.push('', `👉 Revisar e aprovar no app: https://${domain}/`);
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

export function buildCorporateEventFallbackHtml(
  payload: CorporateEventNotificationPayload,
  telegramErrorMessage: string,
): string {
  const checkedAt = (payload.checkedAt ?? new Date()).toLocaleString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    dateStyle: 'short',
    timeStyle: 'short',
  });
  const domain = (payload.domain ?? process.env['DOMAIN'] ?? '').trim();

  const rows = payload.pendingEvents
    .map((event) => {
      const typeLabel = EVENT_TYPE_LABELS_PT[event.type];
      const dateLabel = formatDatePtBr(event.eventDate) ?? '—';
      const actionDesc = describeSuggestedAction(event.suggestedAction) ?? '—';
      const sourceCell = event.sourceUrl
        ? `<a href="${escapeHtml(event.sourceUrl)}">${escapeHtml(event.sourceName)}</a>`
        : escapeHtml(event.sourceName);
      return `<tr>
        <td style="padding:8px;border-bottom:1px solid #e5e7eb;font-weight:bold">${escapeHtml(event.ticker)}</td>
        <td style="padding:8px;border-bottom:1px solid #e5e7eb">${escapeHtml(typeLabel)}</td>
        <td style="padding:8px;border-bottom:1px solid #e5e7eb">${escapeHtml(dateLabel)}</td>
        <td style="padding:8px;border-bottom:1px solid #e5e7eb">
          <div><strong>${escapeHtml(event.title)}</strong></div>
          <div style="font-size:13px;color:#4b5563">${escapeHtml(event.summary.slice(0, 300))}</div>
          <div style="font-size:12px;color:#1d4ed8;margin-top:4px">${escapeHtml(actionDesc)}</div>
          <div style="font-size:12px;color:#6b7280">${sourceCell}</div>
        </td>
      </tr>`;
    })
    .join('');

  const limitationsHtml =
    payload.limitations.length > 0
      ? `<h3>Avisos / limitações</h3><ul>${payload.limitations
          .map((item) => `<li>${escapeHtml(item)}</li>`)
          .join('')}</ul>`
      : '';

  const errorHtml = payload.errorMessage
    ? `<p style="color:#b91c1c"><strong>Erro:</strong> ${escapeHtml(payload.errorMessage)}</p>`
    : '';

  const appLinkHtml = domain
    ? `<p><a href="https://${escapeHtml(domain)}/">Abrir Finance Manager para revisar e aprovar</a></p>`
    : '';

  return `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#222">
    <h2>Finance Manager — Eventos Corporativos</h2>
    <p>Verificado em ${escapeHtml(checkedAt)} (Brasília). A entrega no Telegram falhou (${escapeHtml(telegramErrorMessage)}), portanto este alerta foi enviado por e-mail.</p>
    ${errorHtml}
    ${
      rows
        ? `<table style="border-collapse:collapse;width:100%;text-align:left">
      <thead><tr style="background:#f3f4f6">
        <th style="padding:8px">Ticker</th>
        <th style="padding:8px">Tipo</th>
        <th style="padding:8px">Data</th>
        <th style="padding:8px">Detalhes & Sugestão</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>`
        : ''
    }
    ${limitationsHtml}
    ${appLinkHtml}
  </body></html>`;
}

async function sendResendEmail(subject: string, html: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  const recipient = process.env['BACKUP_NOTIFY_EMAIL'];
  const sender = process.env['BACKUP_FROM_EMAIL'];
  const apiKey = process.env['RESEND_API_KEY'];

  if (!recipient || !sender || !apiKey) {
    throw new Error('BACKUP_NOTIFY_EMAIL, BACKUP_FROM_EMAIL, and RESEND_API_KEY must be configured');
  }

  const response = await fetchImpl('https://api.resend.com/emails', {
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
    signal: AbortSignal.timeout(15_000),
  });

  if (!response.ok) {
    const details = await response.text().catch(() => '');
    throw new Error(`Resend email failed (HTTP ${String(response.status)}): ${details.slice(0, 300)}`);
  }
}

/**
 * Delivers corporate event alerts to Telegram first, falling back to Resend HTML email
 * via `deliverTargetPriceAlerts` when allowEmailFallback is true.
 */
export async function deliverCorporateEventNotifications(
  payload: CorporateEventNotificationPayload,
  options: DeliverCorporateEventNotificationsOptions = {},
): Promise<DeliverCorporateEventNotificationsResult> {
  if (!shouldSendCorporateEventNotification(payload)) {
    return { attempted: false, notified: false, channel: null, error: null };
  }

  const message = buildCorporateEventNotificationText(payload);

  if (!options.allowEmailFallback) {
    try {
      await sendTelegramMessage(message, options);
      return { attempted: true, notified: true, channel: 'telegram', error: null };
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return {
        attempted: true,
        notified: false,
        channel: null,
        error: errorMessage.slice(0, 500),
      };
    }
  }

  const emailSender =
    options.sendEmailImpl ??
    ((subject: string, html: string) => sendResendEmail(subject, html, options.fetchImpl));

  try {
    const delivery = await deliverTargetPriceAlerts(
      () => sendTelegramMessage(message, options),
      async (telegramError) => {
        const tgErrText =
          telegramError instanceof Error ? telegramError.message : String(telegramError);
        const subject =
          payload.runStatus === 'FAILED'
            ? '[Finance Manager] Corporate Events Monitor FAILED (Telegram fallback)'
            : '[Finance Manager] Corporate Events Alert (Telegram delivery failed)';
        const html = buildCorporateEventFallbackHtml(payload, tgErrText);
        await emailSender(subject, html);
      },
    );

    return {
      attempted: true,
      notified: true,
      channel: delivery,
      error: null,
    };
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    return {
      attempted: true,
      notified: false,
      channel: null,
      error: errorMessage.slice(0, 500),
    };
  }
}

export interface CorporateEventStdoutRunSummary {
  status: CorporateEventRunStatus;
  startedAt: Date;
  tickersCheckedCount: number;
  sourcesCheckedCount: number;
  sourcesSucceededCount: number;
  limitations: string[];
  errorMessage: string | null;
}

/** Formats currently pending corporate events + latest run status for Telegram `/show events`. */
export function formatPendingCorporateEventsStdout(
  pendingEvents: readonly NotifiableCorporateEvent[],
  latestRun: CorporateEventStdoutRunSummary | null,
): string {
  const lines: string[] = ['📋 Finance Manager — Eventos Corporativos Pendentes'];

  if (latestRun) {
    const when = latestRun.startedAt.toLocaleString('pt-BR', {
      timeZone: 'America/Sao_Paulo',
      dateStyle: 'short',
      timeStyle: 'short',
    });
    const statusIcon =
      latestRun.status === 'SUCCESS'
        ? '✅'
        : latestRun.status === 'PARTIAL'
          ? '⚠️'
          : latestRun.status === 'FAILED'
            ? '❌'
            : '⏳';
    lines.push(
      `Última verificação: ${when} — ${statusIcon} ${latestRun.status} ` +
        `(${String(latestRun.tickersCheckedCount)} ativos, ` +
        `${String(latestRun.sourcesSucceededCount)}/${String(latestRun.sourcesCheckedCount)} fontes OK)`,
    );
    if (latestRun.errorMessage) {
      lines.push(`Erro: ${latestRun.errorMessage}`);
    }
    if (latestRun.limitations.length > 0) {
      lines.push(`Avisos: ${latestRun.limitations.slice(0, 3).join('; ')}`);
    }
  } else {
    lines.push('Nenhuma verificação de eventos corporativos foi executada ainda.');
  }

  if (pendingEvents.length === 0) {
    lines.push('', 'Nenhum evento corporativo pendente de revisão no momento.');
    return lines.join('\n');
  }

  lines.push('', `🔔 Pendentes (${String(pendingEvents.length)}):`);
  for (const event of pendingEvents.slice(0, 15)) {
    const typeLabel = EVENT_TYPE_LABELS_PT[event.type];
    const dateLabel = formatDatePtBr(event.eventDate);
    lines.push(
      `• ${event.ticker} [${typeLabel}]${dateLabel ? ` (${dateLabel})` : ''}: ${event.title}`,
    );
    const suggestion = describeSuggestedAction(event.suggestedAction);
    if (suggestion) {
      lines.push(`  Sugestão: ${suggestion}`);
    }
  }

  if (pendingEvents.length > 15) {
    lines.push(`... e mais ${String(pendingEvents.length - 15)} evento(s) no painel web.`);
  }

  return chunkTelegramMessage(lines.join('\n'))[0] ?? lines.join('\n');
}
