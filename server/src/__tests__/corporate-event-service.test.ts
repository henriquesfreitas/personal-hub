import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '../generated/prisma/client.js';
import {
  CorporateEventConflictError,
  CorporateEventValidationError,
  createCorporateEventService,
} from '../services/corporate-events/corporate-event-service.js';
import {
  buildCorporateEventNotificationText,
  deliverCorporateEventNotifications,
  formatPendingCorporateEventsStdout,
  type NotifiableCorporateEvent,
} from '../services/corporate-events/corporate-event-notification-service.js';
import { runCorporateEventCheck } from '../services/corporate-events/corporate-event-sync-service.js';

function dec(value: number) {
  return {
    toNumber: () => value,
    toString: () => String(value),
  };
}

function makeEventRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'evt-1',
    investmentId: 'inv-1',
    fingerprint: 'corp:inv-1:SPLIT:2026-12-15:2.0000',
    type: 'SPLIT',
    status: 'PENDING',
    title: 'Desdobramento 2:1',
    summary: 'Ações desdobradas 2:1',
    eventDate: new Date('2026-12-15T12:00:00.000Z'),
    announcedAt: null,
    sourceName: 'Yahoo Finance Splits',
    sourceUrl: 'https://finance.yahoo.com/quote/ITUB3.SA/',
    aiConfidence: 'HIGH',
    suggestedAction: null,
    appliedAction: null,
    appliedOrderId: null,
    appliedCommentId: null,
    notifiedAt: null,
    resolvedAt: null,
    createdAt: new Date('2026-12-15T12:00:00.000Z'),
    updatedAt: new Date('2026-12-15T12:00:00.000Z'),
    investment: {
      id: 'inv-1',
      ticker: 'ITUB3',
      sector: 'Bancos',
      archivedAt: null,
      monitorCorporateEvents: false,
      targetBuyPrice: dec(28),
      targetSellPrice: dec(40),
      targetBuyQuantity: dec(50),
      targetSellQuantity: dec(20),
      orders: [
        {
          id: 'ord-1',
          type: 'BUY',
          quantity: dec(100),
          price: dec(30),
          orderDate: new Date('2026-01-10T12:00:00.000Z'),
          createdAt: new Date('2026-01-10T12:00:00.000Z'),
        },
      ],
    },
    ...overrides,
  };
}

function makeTransactionFakeDb(initialEvent: ReturnType<typeof makeEventRow>, collisionRow: unknown = null) {
  const tx = {
    corporateEvent: {
      findUnique: vi.fn().mockResolvedValue(initialEvent),
      update: vi.fn().mockResolvedValue({ ...initialEvent, status: 'APPROVED' }),
    },
    investment: {
      findUnique: vi.fn().mockResolvedValue(collisionRow),
      update: vi.fn().mockResolvedValue(initialEvent.investment),
    },
    order: {
      create: vi.fn().mockResolvedValue({ id: 'new-order-1' }),
    },
    comment: {
      create: vi.fn().mockResolvedValue({ id: 'new-comment-1' }),
    },
  };

  const refreshedEvent = {
    ...initialEvent,
    status: 'APPROVED',
    appliedOrderId: 'new-order-1',
    appliedCommentId: 'new-comment-1',
    resolvedAt: new Date('2026-12-16T12:00:00.000Z'),
  };

  const db = {
    $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
    corporateEvent: {
      findUnique: vi.fn().mockResolvedValue(initialEvent),
      findUniqueOrThrow: vi.fn().mockResolvedValue(refreshedEvent),
      update: vi.fn().mockResolvedValue(refreshedEvent),
    },
    corporateEventCheckRun: {
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
  };

  return { db: db as unknown as PrismaClient, tx, rawDb: db };
}

describe('corporateEventService.approveEvent', () => {
  it('atomically creates SPLIT order, scales targets, records comment, and approves event', async () => {
    const { db, tx } = makeTransactionFakeDb(makeEventRow());
    const service = createCorporateEventService(db);

    const result = await service.approveEvent('evt-1', {
      applyOrder: true,
      orderType: 'SPLIT',
      orderQuantity: 2,
      orderPrice: 0,
      orderDate: '2026-12-15',
      adjustTargets: true,
      targetFactor: 2,
      renameTicker: false,
      addComment: true,
      commentContent: 'Desdobramento 2:1 aplicado',
    });

    expect(result.status).toBe('APPROVED');
    expect(tx.order.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        investmentId: 'inv-1',
        type: 'SPLIT',
        quantity: 2,
        price: 0,
      }),
    });
    expect(tx.investment.update).toHaveBeenCalledWith({
      where: { id: 'inv-1' },
      data: {
        targetBuyPrice: 14,
        targetSellPrice: 20,
        targetBuyQuantity: 100,
        targetSellQuantity: 40,
      },
    });
    expect(tx.comment.create).toHaveBeenCalledWith({
      data: { investmentId: 'inv-1', content: 'Desdobramento 2:1 aplicado' },
    });
    expect(tx.corporateEvent.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'evt-1' },
        data: expect.objectContaining({
          status: 'APPROVED',
          appliedOrderId: 'new-order-1',
          appliedCommentId: 'new-comment-1',
        }),
      }),
    );
  });

  it('rejects BONUS approval when orderPrice (IRPF attributed unit cost) is missing or <= 0', async () => {
    const { db, tx } = makeTransactionFakeDb(makeEventRow({ type: 'BONUS' }));
    const service = createCorporateEventService(db);

    await expect(
      service.approveEvent('evt-1', {
        applyOrder: true,
        orderType: 'BONUS',
        orderQuantity: 10,
        orderPrice: 0,
        orderDate: '2026-12-15',
        adjustTargets: false,
        renameTicker: false,
        addComment: true,
        commentContent: 'Bonificação',
      }),
    ).rejects.toThrow(CorporateEventValidationError);

    expect(tx.order.create).not.toHaveBeenCalled();
  });

  it('renames ticker in-place on INCORPORATION/TICKER_CHANGE and rejects collisions with 409 Conflict', async () => {
    // Successful rename
    const { db, tx } = makeTransactionFakeDb(
      makeEventRow({ type: 'TICKER_CHANGE' }),
      null,
    );
    const service = createCorporateEventService(db);
    await service.approveEvent('evt-1', {
      applyOrder: false,
      adjustTargets: false,
      renameTicker: true,
      newTicker: 'itub4',
      addComment: true,
      commentContent: 'Mudança de ticker',
    });

    expect(tx.investment.update).toHaveBeenCalledWith({
      where: { id: 'inv-1' },
      data: { ticker: 'ITUB4' },
    });

    // Collision -> 409 Conflict
    const collisionFixture = makeTransactionFakeDb(
      makeEventRow({ type: 'INCORPORATION' }),
      { id: 'inv-other', ticker: 'ITUB4' },
    );
    const collisionService = createCorporateEventService(collisionFixture.db);
    await expect(
      collisionService.approveEvent('evt-1', {
        applyOrder: false,
        adjustTargets: false,
        renameTicker: true,
        newTicker: 'ITUB4',
        addComment: true,
        commentContent: 'Incorporação',
      }),
    ).rejects.toThrow(CorporateEventConflictError);
    expect(collisionFixture.tx.investment.update).not.toHaveBeenCalled();
  });

  it('supports informational comment-only approval and rejects already-resolved or archived events', async () => {
    const { db, tx } = makeTransactionFakeDb(makeEventRow({ type: 'VOTING' }));
    const service = createCorporateEventService(db);

    await service.approveEvent('evt-1', {
      applyOrder: false,
      adjustTargets: false,
      renameTicker: false,
      addComment: true,
      commentContent: 'AGE registrada no histórico.',
    });
    expect(tx.order.create).not.toHaveBeenCalled();
    expect(tx.investment.update).not.toHaveBeenCalled();
    expect(tx.comment.create).toHaveBeenCalledTimes(1);

    // Already approved -> 409
    const resolvedFixture = makeTransactionFakeDb(makeEventRow({ status: 'APPROVED' }));
    await expect(
      createCorporateEventService(resolvedFixture.db).approveEvent('evt-1', {
        applyOrder: false,
        adjustTargets: false,
        renameTicker: false,
        addComment: false,
      }),
    ).rejects.toThrow(CorporateEventConflictError);

    // Archived investment -> 409
    const archivedRow = makeEventRow();
    archivedRow.investment.archivedAt = new Date() as unknown as null;
    const archivedFixture = makeTransactionFakeDb(archivedRow);
    await expect(
      createCorporateEventService(archivedFixture.db).approveEvent('evt-1', {
        applyOrder: false,
        adjustTargets: false,
        renameTicker: false,
        addComment: false,
      }),
    ).rejects.toThrow(CorporateEventConflictError);
  });

  it('dismisses PENDING events and reopens DISMISSED events back to PENDING', async () => {
    const { db, rawDb } = makeTransactionFakeDb(makeEventRow({ status: 'PENDING' }));
    const service = createCorporateEventService(db);

    rawDb.corporateEvent.findUnique.mockResolvedValueOnce({ id: 'evt-1', status: 'PENDING' });
    rawDb.corporateEvent.update.mockResolvedValueOnce(makeEventRow({ status: 'DISMISSED' }));
    const dismissed = await service.dismissEvent('evt-1');
    expect(dismissed.status).toBe('DISMISSED');

    rawDb.corporateEvent.findUnique.mockResolvedValueOnce({ id: 'evt-1', status: 'DISMISSED' });
    rawDb.corporateEvent.update.mockResolvedValueOnce(makeEventRow({ status: 'PENDING' }));
    const reopened = await service.reopenEvent('evt-1');
    expect(reopened.status).toBe('PENDING');
  });
});

describe('corporate event notifications & sync notifiedAt safety', () => {
  const sampleEvent: NotifiableCorporateEvent = {
    id: 'evt-1',
    ticker: 'WEGE3',
    type: 'SPLIT',
    title: 'Desdobramento 2:1',
    summary: 'Split 2:1',
    eventDate: new Date('2026-12-15T12:00:00.000Z'),
    sourceName: 'Yahoo Finance Splits',
    sourceUrl: 'https://finance.yahoo.com/quote/WEGE3.SA/',
    suggestedAction: null,
  };

  it('formats Telegram notifications and /show output as a short list with only ticker and importance reason', () => {
    const mergerEvent: NotifiableCorporateEvent = {
      id: 'evt-merger',
      ticker: 'ITUB3',
      type: 'INCORPORATION',
      title: 'AGE de fusão e incorporação — ITUB3',
      summary: 'Resumo longo com detalhes completos da assembleia extraordinária e proposta.',
      eventDate: new Date('2026-12-15T12:00:00.000Z'),
      sourceName: 'CVM Dados Abertos (IPE)',
      sourceUrl: 'https://www.rad.cvm.gov.br/doc/merger',
      suggestedAction: {
        applyOrder: false,
        orderType: null,
        splitFactor: null,
        bonusRatio: null,
        bonusQuantity: null,
        bonusUnitCost: null,
        orderDate: '2026-12-15',
        adjustTargets: false,
        targetFactor: null,
        renameTicker: false,
        newTicker: null,
        suggestedComment: 'AGE de fusão',
        importanceReason: 'Votação de fusão e incorporação societária',
        alreadyAppliedOrderId: null,
        alreadyAppliedOrderSummary: null,
      },
    };
    const splitEventWithoutReason: NotifiableCorporateEvent = {
      ...sampleEvent,
      title: 'Desdobramento 2:1 — WEGE3',
      summary: 'Detalhes extensos do desdobramento 2:1.',
      sourceUrl: 'https://finance.yahoo.com/quote/WEGE3.SA/',
    };

    const telegramText = buildCorporateEventNotificationText({
      runStatus: 'SUCCESS',
      pendingEvents: [mergerEvent, splitEventWithoutReason],
      limitations: [],
      errorMessage: null,
      domain: 'finance.example.com',
    });

    expect(telegramText).toContain('• ITUB3 — Incorporação: Votação de fusão e incorporação societária');
    expect(telegramText).toContain('• WEGE3 — Desdobramento 2:1');
    expect(telegramText).toContain('https://finance.example.com/');
    expect(telegramText).not.toContain('Resumo longo com detalhes completos');
    expect(telegramText).not.toContain('Sugestão:');
    expect(telegramText).not.toContain('https://www.rad.cvm.gov.br/doc/merger');
    expect(telegramText).not.toContain('https://finance.yahoo.com/quote/WEGE3.SA/');

    const stdoutText = formatPendingCorporateEventsStdout([mergerEvent, splitEventWithoutReason], null);
    expect(stdoutText).toContain('• ITUB3 — Incorporação: Votação de fusão e incorporação societária');
    expect(stdoutText).toContain('• WEGE3 — Desdobramento 2:1');
    expect(stdoutText).toContain('Acesse o app para ver detalhes');
    expect(stdoutText).not.toContain('Sugestão:');
  });

  it('falls back to Resend email when Telegram fails, and sends nothing on clean empty runs', async () => {
    const clean = await deliverCorporateEventNotifications({
      runStatus: 'SUCCESS',
      pendingEvents: [],
      limitations: [],
      errorMessage: null,
    });
    expect(clean.attempted).toBe(false);
    expect(clean.notified).toBe(false);

    const emailMock = vi.fn().mockResolvedValue(undefined);
    const tgFailFetch = vi.fn().mockResolvedValue(new Response('bad', { status: 500 }));
    const fallback = await deliverCorporateEventNotifications(
      {
        runStatus: 'SUCCESS',
        pendingEvents: [sampleEvent],
        limitations: [],
        errorMessage: null,
      },
      {
        botToken: 'tok',
        chatId: '123',
        allowEmailFallback: true,
        fetchImpl: tgFailFetch as unknown as typeof fetch,
        sendEmailImpl: emailMock,
      },
    );

    expect(fallback.notified).toBe(true);
    expect(fallback.channel).toBe('email-fallback');
    expect(emailMock).toHaveBeenCalledTimes(1);
  });

  it('does NOT set notifiedAt when notification delivery fails during sync', async () => {
    const updateManyEvents = vi.fn().mockResolvedValue({ count: 0 });
    const fakeDb = {
      corporateEventCheckRun: {
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({ id: 'run-1', startedAt: new Date() }),
        update: vi.fn().mockResolvedValue({}),
      },
      corporateEventCheckSourceLog: {
        createMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      investment: {
        findMany: vi.fn().mockResolvedValue([]),
      },
      corporateEvent: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'evt-unnotified',
            type: 'SPLIT',
            title: 'Split',
            summary: 'Split',
            eventDate: new Date('2026-12-15T12:00:00.000Z'),
            sourceName: 'Yahoo',
            sourceUrl: null,
            suggestedAction: null,
            investment: { ticker: 'WEGE3' },
          },
        ]),
        updateMany: updateManyEvents,
      },
    } as unknown as PrismaClient;

    const summary = await runCorporateEventCheck(fakeDb, {
      trigger: 'SCHEDULED',
      notifyTelegram: true,
      allowEmailFallback: false,
      notificationOptions: {
        botToken: 'tok',
        chatId: '123',
        fetchImpl: vi.fn().mockResolvedValue(new Response('fail', { status: 502 })) as unknown as typeof fetch,
      },
    });

    expect(summary.telegramNotified).toBe(false);
    expect(updateManyEvents).not.toHaveBeenCalled();
  });

  it('persists only AI-approved important events and auto-dismisses unnotified pending events downgraded to not important', async () => {
    const createEvent = vi.fn().mockResolvedValue({ id: 'evt-new' });
    const updateEvent = vi.fn().mockResolvedValue({});
    const fakeDb = {
      corporateEventCheckRun: {
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({ id: 'run-2', startedAt: new Date() }),
        update: vi.fn().mockResolvedValue({}),
      },
      corporateEventCheckSourceLog: {
        createMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      investment: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'inv-1',
            ticker: 'ITUB3',
            type: 'STOCK',
            sector: 'Bancos',
            cvmCode: '19348',
            cnpj: '60872504000123',
            archivedAt: null,
            monitorCorporateEvents: true,
            targetBuyPrice: null,
            targetSellPrice: null,
            targetBuyQuantity: null,
            targetSellQuantity: null,
            orders: [
              {
                id: 'ord-1',
                type: 'BUY',
                quantity: dec(100),
                price: dec(30),
                orderDate: new Date('2026-01-10T12:00:00.000Z'),
                createdAt: new Date('2026-01-10T12:00:00.000Z'),
              },
            ],
          },
        ]),
      },
      corporateEvent: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'evt-stale-routine',
            fingerprint: 'corp:inv-1:cvm_ipe:prot-routine',
            status: 'PENDING',
            notifiedAt: null,
          },
        ]),
        create: createEvent,
        update: updateEvent,
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
    } as unknown as PrismaClient;

    const summary = await runCorporateEventCheck(fakeDb, {
      trigger: 'MANUAL_UI',
      notifyTelegram: false,
      fetchSourcesImpl: vi.fn().mockResolvedValue([
        {
          sourceKey: 'cvm_ipe',
          sourceName: 'CVM Dados Abertos (IPE)',
          status: 'OK',
          httpStatus: 200,
          itemsFetched: 2,
          eventsMatched: 2,
          durationMs: 50,
          warningMessage: null,
          errorMessage: null,
          metadataUpdates: [],
          candidates: [
            {
              investmentId: 'inv-1',
              ticker: 'ITUB3',
              sourceKey: 'cvm_ipe',
              sourceName: 'CVM Dados Abertos (IPE)',
              sourceUrl: 'https://www.rad.cvm.gov.br/doc/routine',
              typeHint: 'VOTING',
              isStructured: false,
              category: 'Assembleia',
              title: 'Assembleia — AGO — Aprovação de contas',
              rawDetails: 'AGO rotineira',
              eventDate: '2026-12-15',
              announcedAt: null,
              splitFactorHint: null,
              bonusRatioHint: null,
              bonusUnitCostHint: null,
              newTickerHint: null,
              externalProtocolId: 'prot-routine',
            },
            {
              investmentId: 'inv-1',
              ticker: 'ITUB3',
              sourceKey: 'cvm_ipe',
              sourceName: 'CVM Dados Abertos (IPE)',
              sourceUrl: 'https://www.rad.cvm.gov.br/doc/merger',
              typeHint: 'INCORPORATION',
              isStructured: false,
              category: 'Assembleia',
              title: 'Assembleia — AGE — Fusão e Incorporação',
              rawDetails: 'AGE fusão societária',
              eventDate: '2026-12-16',
              announcedAt: null,
              splitFactorHint: null,
              bonusRatioHint: null,
              bonusUnitCostHint: null,
              newTickerHint: null,
              externalProtocolId: 'prot-merger',
            },
          ],
        },
      ]),
      analyzeEventsImpl: vi.fn().mockResolvedValue({
        provider: 'gemini',
        modelUsed: 'gemini-3.5-flash-lite',
        aiStatus: 'OK',
        aiErrorMessage: null,
        limitations: [],
        events: [
          {
            fingerprint: 'corp:inv-1:cvm_ipe:prot-routine',
            investmentId: 'inv-1',
            isImportant: false,
            type: 'VOTING',
            title: 'AGO rotineira',
            summary: 'Aprovação de contas.',
            eventDate: '2026-12-15',
            announcedAt: null,
            sourceName: 'CVM Dados Abertos (IPE)',
            sourceUrl: 'https://www.rad.cvm.gov.br/doc/routine',
            aiConfidence: 'HIGH',
            suggestedAction: {
              applyOrder: false,
              orderType: null,
              splitFactor: null,
              bonusRatio: null,
              bonusQuantity: null,
              bonusUnitCost: null,
              orderDate: '2026-12-15',
              adjustTargets: false,
              targetFactor: null,
              renameTicker: false,
              newTicker: null,
              suggestedComment: '',
              alreadyAppliedOrderId: null,
              alreadyAppliedOrderSummary: null,
            },
          },
          {
            fingerprint: 'corp:inv-1:cvm_ipe:prot-merger',
            investmentId: 'inv-1',
            isImportant: true,
            type: 'INCORPORATION',
            title: 'AGE de Fusão e Incorporação',
            summary: 'Votação de fusão societária.',
            eventDate: '2026-12-16',
            announcedAt: null,
            sourceName: 'CVM Dados Abertos (IPE)',
            sourceUrl: 'https://www.rad.cvm.gov.br/doc/merger',
            aiConfidence: 'HIGH',
            suggestedAction: {
              applyOrder: false,
              orderType: null,
              splitFactor: null,
              bonusRatio: null,
              bonusQuantity: null,
              bonusUnitCost: null,
              orderDate: '2026-12-16',
              adjustTargets: false,
              targetFactor: null,
              renameTicker: false,
              newTicker: null,
              suggestedComment: 'AGE de fusão',
              alreadyAppliedOrderId: null,
              alreadyAppliedOrderSummary: null,
            },
          },
        ],
      }),
    });

    expect(summary.newAlertsCount).toBe(1);
    expect(createEvent).toHaveBeenCalledTimes(1);
    expect(createEvent).toHaveBeenCalledWith({
      data: expect.objectContaining({
        fingerprint: 'corp:inv-1:cvm_ipe:prot-merger',
        type: 'INCORPORATION',
      }),
    });
    expect(updateEvent).toHaveBeenCalledWith({
      where: { id: 'evt-stale-routine' },
      data: expect.objectContaining({ status: 'DISMISSED' }),
    });
  });
});
