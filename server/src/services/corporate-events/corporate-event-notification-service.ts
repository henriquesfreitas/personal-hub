import type {
  CorporateEventRunStatus,
  CorporateEventType,
} from '../../generated/prisma/client.js';
import type {
  CorporateEventSuggestedAction,
  CorporateEventUpdateEntry,
} from '../../types/corporate-event.js';
import { formatBrasiliaTimestamp, formatDatePtBr } from '../../lib/date.js';
import {
  chunkTelegramMessage,
  deliverWithTelegramFallback,
  sendResendEmail,
  sendTelegramMessage,
  type SendTelegramOptions,
} from '../../lib/notifications.js';
import { escapeHtml, normalizeSearchText } from '../../lib/text.js';
import {
  formatTelegramActionTags,
  getSeverityRank,
  hasSuggestedPortfolioMutation,
  isTelegramNotifiableCorporateEvent,
  resolveEffectiveActionSeverity,
} from './action-guidance.js';

export {
  hasSuggestedPortfolioMutation,
  isTelegramNotifiableCorporateEvent,
  resolveEffectiveActionSeverity,
};

export interface NotifiableCorporateEvent {
  id: string;
  ticker: string;
  type: CorporateEventType;
  title: string;
  summary: string;
  eventDate: Date | null;
  sourceName: string;
  sourceUrl: string | null;
  updates?: readonly CorporateEventUpdateEntry[];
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

export function filterTelegramNotifiableEvents<T extends NotifiableCorporateEvent>(
  events: readonly T[],
): T[] {
  return events.filter((event) => isTelegramNotifiableCorporateEvent(event));
}

export function shouldSendCorporateEventNotification(
  payload: CorporateEventNotificationPayload,
): boolean {
  return (
    filterTelegramNotifiableEvents(payload.pendingEvents).length > 0 ||
    payload.runStatus === 'FAILED' ||
    payload.runStatus === 'PARTIAL'
  );
}

function truncateCompact(text: string, maxLength: number): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxLength) return collapsed;
  return `${collapsed.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

/**
 * Formats a concise single-line explanation of why a corporate event is important
 * for Telegram alerts, avoiding redundant ticker/type prefixes.
 */
export function formatShortImportanceReason(event: NotifiableCorporateEvent): string {
  const typeLabel = EVENT_TYPE_LABELS_PT[event.type];
  const normalizedType = normalizeSearchText(typeLabel);

  const aiReason = event.suggestedAction?.importanceReason?.trim() ?? '';
  if (aiReason) {
    const compact = truncateCompact(aiReason, 140);
    if (normalizeSearchText(compact).startsWith(normalizedType)) {
      return compact;
    }
    return `${typeLabel}: ${compact}`;
  }

  const firstUpdate = event.updates && event.updates.length > 1 ? event.updates[0] : undefined;
  const latestUpdateText = firstUpdate
    ? (firstUpdate.summary.trim() ? firstUpdate.summary : firstUpdate.title).trim()
    : '';
  if (latestUpdateText) {
    const compactUpdate = truncateCompact(latestUpdateText, 120);
    return `${typeLabel} (Atualização): ${compactUpdate}`;
  }

  const escapedTicker = event.ticker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const cleanedTitle = event.title
    .replace(new RegExp(`\\s*[—–-]\\s*${escapedTicker}$`, 'i'), '')
    .trim();

  if (!cleanedTitle) return typeLabel;

  const compactTitle = truncateCompact(cleanedTitle, 120);
  if (normalizeSearchText(compactTitle).startsWith(normalizedType)) {
    return compactTitle;
  }
  return `${typeLabel}: ${compactTitle}`;
}

function formatTelegramEventLine(event: NotifiableCorporateEvent): string {
  const severity = resolveEffectiveActionSeverity(event);
  const reason = formatShortImportanceReason(event);

  if (severity === 'HIGH') {
    const tags = formatTelegramActionTags(event);
    const tagSuffix = tags.length > 0 ? ` [${tags.join(', ')}]` : '';
    return `• 🔴 ${event.ticker}${tagSuffix} — ${reason}`;
  }

  if (severity === 'MEDIUM') {
    return `• 🟡 ${event.ticker} — ${reason}`;
  }

  return `• ${event.ticker} — ${reason}`;
}

export function buildCorporateEventNotificationText(
  payload: CorporateEventNotificationPayload,
): string {
  const checkedAt = formatBrasiliaTimestamp(payload.checkedAt ?? new Date());
  const domain = (payload.domain ?? process.env['DOMAIN'] ?? '').trim();
  const alertableEvents = filterTelegramNotifiableEvents(payload.pendingEvents);

  const lines: string[] = [];
  if (payload.runStatus === 'FAILED') {
    lines.push(`⚠️ Eventos Corporativos — FALHA (${checkedAt})`);
  } else if (payload.runStatus === 'PARTIAL') {
    lines.push(`⚠️ Eventos Corporativos (${checkedAt} — com limitações)`);
  } else {
    lines.push(`📢 Eventos Corporativos (${checkedAt})`);
  }

  if (alertableEvents.length > 0) {
    lines.push('');
    for (const event of alertableEvents) {
      lines.push(formatTelegramEventLine(event));
    }

    if (domain) {
      lines.push('', `👉 Ver detalhes no app: https://${domain}/`);
    } else {
      lines.push('', '👉 Acesse o app para ver mais detalhes.');
    }
  }

  if (payload.errorMessage) {
    lines.push('', `❌ Erro: ${payload.errorMessage}`);
  }

  if (payload.limitations.length > 0) {
    lines.push('', '⚠️ Avisos:');
    for (const limitation of payload.limitations.slice(0, 5)) {
      lines.push(`- ${limitation}`);
    }
  }

  return lines.join('\n');
}

export function buildCorporateEventFallbackHtml(
  payload: CorporateEventNotificationPayload,
  telegramErrorMessage: string,
): string {
  const checkedAt = formatBrasiliaTimestamp(payload.checkedAt ?? new Date());
  const domain = (payload.domain ?? process.env['DOMAIN'] ?? '').trim();
  const alertableEvents = filterTelegramNotifiableEvents(payload.pendingEvents);

  const rows = alertableEvents
    .map((event) => {
      const typeLabel = EVENT_TYPE_LABELS_PT[event.type];
      const dateLabel = formatDatePtBr(event.eventDate) ?? '—';
      const actionDesc = describeSuggestedAction(event.suggestedAction) ?? '—';
      const actionSummaryText = event.suggestedAction?.actionSummary?.trim() ?? '';
      const actionSummaryHtml = actionSummaryText
        ? `<div style="font-size:12px;color:#b91c1c;font-weight:bold;margin-top:4px">${escapeHtml(actionSummaryText)}</div>`
        : '';
      const sourceCell = event.sourceUrl
        ? `<a href="${escapeHtml(event.sourceUrl)}">${escapeHtml(event.sourceName)}</a>`
        : escapeHtml(event.sourceName);
      const updatesHtml =
        event.updates && event.updates.length > 1
          ? `<ul style="margin:6px 0 0 16px;padding:0;font-size:12px;color:#374151">${event.updates
              .slice(0, 4)
              .map((u) => {
                const d = u.date ? `<strong>${escapeHtml(u.date)}</strong>: ` : '';
                return `<li>${d}${escapeHtml(truncateCompact(u.summary || u.title, 180))}</li>`;
              })
              .join('')}</ul>`
          : '';
      return `<tr>
        <td style="padding:8px;border-bottom:1px solid #e5e7eb;font-weight:bold">${escapeHtml(event.ticker)}</td>
        <td style="padding:8px;border-bottom:1px solid #e5e7eb">${escapeHtml(typeLabel)}</td>
        <td style="padding:8px;border-bottom:1px solid #e5e7eb">${escapeHtml(dateLabel)}</td>
        <td style="padding:8px;border-bottom:1px solid #e5e7eb">
          <div><strong>${escapeHtml(event.title)}</strong></div>
          <div style="font-size:13px;color:#4b5563">${escapeHtml(event.summary.slice(0, 300))}</div>
          ${actionSummaryHtml}
          ${updatesHtml}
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

/**
 * Delivers corporate event alerts to Telegram first, falling back to Resend HTML email
 * via `deliverWithTelegramFallback` when allowEmailFallback is true.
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
    ((subject: string, html: string) =>
      sendResendEmail({
        subject,
        html,
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      }).then(() => undefined));

  try {
    const delivery = await deliverWithTelegramFallback(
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
    const when = formatBrasiliaTimestamp(latestRun.startedAt);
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

  const sortedEvents = [...pendingEvents].sort(
    (a, b) =>
      getSeverityRank(resolveEffectiveActionSeverity(b)) -
      getSeverityRank(resolveEffectiveActionSeverity(a)),
  );
  const actionableCount = sortedEvents.filter(isTelegramNotifiableCorporateEvent).length;
  const headerSuffix =
    actionableCount > 0
      ? actionableCount === 1
        ? ' — 1 requer ação/atenção grave'
        : ` — ${String(actionableCount)} requerem ação/atenção grave`
      : '';

  lines.push('', `🔔 Pendentes (${String(sortedEvents.length)}${headerSuffix}):`);
  for (const event of sortedEvents.slice(0, 15)) {
    lines.push(formatTelegramEventLine(event));
  }

  if (sortedEvents.length > 15) {
    lines.push(`... e mais ${String(sortedEvents.length - 15)} evento(s) no app.`);
  }

  lines.push('', '👉 Acesse o app para ver detalhes e aprovar.');

  return chunkTelegramMessage(lines.join('\n'))[0] ?? lines.join('\n');
}
