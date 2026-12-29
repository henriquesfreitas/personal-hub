import { describe, expect, it, vi } from 'vitest';
import {
  buildCorporateEventFallbackHtml,
  buildCorporateEventNotificationText,
  deliverCorporateEventNotifications,
  formatPendingCorporateEventsStdout,
  formatShortImportanceReason,
  shouldSendCorporateEventNotification,
  type CorporateEventNotificationPayload,
  type NotifiableCorporateEvent,
} from '../services/corporate-events/corporate-event-notification-service.js';

function makeEvent(overrides: Partial<NotifiableCorporateEvent> = {}): NotifiableCorporateEvent {
  return {
    id: 'evt-1',
    ticker: 'WEGE3',
    type: 'SPLIT',
    title: 'Desdobramento 2:1 — WEGE3',
    summary: 'Aprovado desdobramento na proporção de 2 para 1.',
    eventDate: new Date('2026-06-15T00:00:00.000Z'),
    sourceName: 'B3',
    sourceUrl: 'https://example.com/b3/evt-1',
    suggestedAction: {
      orderType: 'SPLIT',
      splitFactor: 2,
      bonusQuantity: null,
      bonusUnitCost: null,
      adjustTargets: true,
      targetFactor: 0.5,
      renameTicker: false,
      newTicker: null,
      alreadyAppliedOrderId: null,
      importanceReason: 'Ações serão multiplicadas por 2x em 15/06.',
    },
    ...overrides,
  };
}

describe('corporate-event-notification-service', () => {
  it('decides when notifications should be sent (silent on clean SUCCESS with zero events)', () => {
    expect(
      shouldSendCorporateEventNotification({
        runStatus: 'SUCCESS',
        pendingEvents: [],
        limitations: [],
        errorMessage: null,
      }),
    ).toBe(false);

    expect(
      shouldSendCorporateEventNotification({
        runStatus: 'PARTIAL',
        pendingEvents: [],
        limitations: ['CVM timeout'],
        errorMessage: null,
      }),
    ).toBe(true);

    expect(
      shouldSendCorporateEventNotification({
        runStatus: 'SUCCESS',
        pendingEvents: [makeEvent()],
        limitations: [],
        errorMessage: null,
      }),
    ).toBe(true);
  });

  it('formats short importance reasons from AI reason, latest update, or cleaned title', () => {
    expect(formatShortImportanceReason(makeEvent())).toBe(
      'Desdobramento: Ações serão multiplicadas por 2x em 15/06.',
    );

    expect(
      formatShortImportanceReason(
        makeEvent({
          suggestedAction: null,
          updates: [
            { date: '2026-06-10', title: 'Atualização', summary: 'Nova data definida', sourceName: 'CVM', sourceUrl: null },
            { date: '2026-06-01', title: 'Proposta', summary: 'Proposta inicial', sourceName: 'CVM', sourceUrl: null },
          ],
        }),
      ),
    ).toBe('Desdobramento (Atualização): Nova data definida');

    expect(
      formatShortImportanceReason(
        makeEvent({
          suggestedAction: null,
          title: 'Desdobramento 2:1 — WEGE3',
        }),
      ),
    ).toBe('Desdobramento 2:1');
  });

  it('builds Telegram notification text for SUCCESS, PARTIAL, and FAILED runs', () => {
    const successText = buildCorporateEventNotificationText({
      runStatus: 'SUCCESS',
      pendingEvents: [makeEvent()],
      limitations: [],
      errorMessage: null,
      checkedAt: new Date('2026-06-10T12:00:00.000Z'),
      domain: 'finance.example.com',
    });
    expect(successText).toContain('📢 Eventos Corporativos');
    expect(successText).toContain('• WEGE3 — Desdobramento:');
    expect(successText).toContain('https://finance.example.com/');

    const failedText = buildCorporateEventNotificationText({
      runStatus: 'FAILED',
      pendingEvents: [],
      limitations: ['Fonte B3 indisponível'],
      errorMessage: 'All sources failed',
      checkedAt: new Date('2026-06-10T12:00:00.000Z'),
      domain: '',
    });
    expect(failedText).toContain('⚠️ Eventos Corporativos — FALHA');
    expect(failedText).toContain('❌ Erro: All sources failed');
    expect(failedText).toContain('- Fonte B3 indisponível');
  });

  it('builds escaped HTML fallback email including BONUS/rename suggestions and updates', () => {
    const html = buildCorporateEventFallbackHtml(
      {
        runStatus: 'PARTIAL',
        pendingEvents: [
          makeEvent({
            type: 'BONUS',
            ticker: 'ITUB<3>',
            suggestedAction: {
              orderType: 'BONUS',
              splitFactor: null,
              bonusQuantity: 10,
              bonusUnitCost: 22.5,
              adjustTargets: false,
              targetFactor: null,
              renameTicker: true,
              newTicker: 'ITUB4',
              alreadyAppliedOrderId: 'ord-1',
              importanceReason: null,
            },
            updates: [
              { date: '2026-06-10', title: 'Update 2', summary: 'Detalhes finais', sourceName: 'B3', sourceUrl: null },
              { date: '2026-06-01', title: 'Update 1', summary: 'Aviso inicial', sourceName: 'B3', sourceUrl: null },
            ],
          }),
        ],
        limitations: ['Gemini quota exceeded'],
        errorMessage: null,
        domain: 'finance.example.com',
      },
      'Telegram HTTP 500',
    );

    expect(html).toContain('ITUB&lt;3&gt;');
    expect(html).toContain('Ordem BONUS 10 ações a R$ 22.50');
    expect(html).toContain('Renomear para ITUB4');
    expect(html).toContain('Ordem semelhante já existe');
    expect(html).toContain('Detalhes finais');
    expect(html).toContain('Gemini quota exceeded');
  });

  it('delivers via Telegram, falls back to email on failure, and handles both-failed cleanly', async () => {
    const cleanRes = await deliverCorporateEventNotifications({
      runStatus: 'SUCCESS',
      pendingEvents: [],
      limitations: [],
      errorMessage: null,
    });
    expect(cleanRes).toEqual({ attempted: false, notified: false, channel: null, error: null });

    const payload: CorporateEventNotificationPayload = {
      runStatus: 'SUCCESS',
      pendingEvents: [makeEvent()],
      limitations: [],
      errorMessage: null,
    };

    // Telegram fails without email fallback
    const noFallbackRes = await deliverCorporateEventNotifications(payload, {
      allowEmailFallback: false,
      env: { TELEGRAM_BOT_TOKEN: 'tok', TELEGRAM_CHAT_ID: '123' },
      fetchImpl: vi.fn().mockResolvedValue(new Response('err', { status: 500 })),
    });
    expect(noFallbackRes.attempted).toBe(true);
    expect(noFallbackRes.notified).toBe(false);
    expect(noFallbackRes.error).toContain('500');

    // Telegram fails -> email fallback succeeds
    const sendEmailImpl = vi.fn().mockResolvedValueOnce(undefined);
    const fallbackRes = await deliverCorporateEventNotifications(payload, {
      allowEmailFallback: true,
      env: { TELEGRAM_BOT_TOKEN: 'tok', TELEGRAM_CHAT_ID: '123' },
      fetchImpl: vi.fn().mockResolvedValue(new Response('err', { status: 500 })),
      sendEmailImpl,
    });
    expect(fallbackRes).toEqual({
      attempted: true,
      notified: true,
      channel: 'email-fallback',
      error: null,
    });
    expect(sendEmailImpl).toHaveBeenCalledTimes(1);

    // Both Telegram and email fallback fail
    const bothFailedRes = await deliverCorporateEventNotifications(payload, {
      allowEmailFallback: true,
      env: { TELEGRAM_BOT_TOKEN: 'tok', TELEGRAM_CHAT_ID: '123' },
      fetchImpl: vi.fn().mockResolvedValue(new Response('err', { status: 500 })),
      sendEmailImpl: vi.fn().mockRejectedValueOnce(new Error('Resend 503')),
    });
    expect(bothFailedRes.notified).toBe(false);
    expect(bothFailedRes.channel).toBeNull();
  });

  it('formats stdout summary for empty state, latest run metadata, and >15 pending events', () => {
    const emptyOut = formatPendingCorporateEventsStdout([], null);
    expect(emptyOut).toContain('Nenhuma verificação de eventos corporativos foi executada ainda.');
    expect(emptyOut).toContain('Nenhum evento corporativo pendente');

    const manyEvents = Array.from({ length: 17 }, (_, i) =>
      makeEvent({ id: `evt-${String(i)}`, ticker: `TKR${String(i)}` }),
    );
    const fullOut = formatPendingCorporateEventsStdout(manyEvents, {
      status: 'PARTIAL',
      startedAt: new Date('2026-06-10T12:00:00.000Z'),
      tickersCheckedCount: 10,
      sourcesCheckedCount: 4,
      sourcesSucceededCount: 3,
      limitations: ['B3 slow'],
      errorMessage: null,
    });
    expect(fullOut).toContain('⚠️ PARTIAL');
    expect(fullOut).toContain('Avisos: B3 slow');
    expect(fullOut).toContain('... e mais 2 evento(s) no app.');
  });
});
