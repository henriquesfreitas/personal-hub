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

  it('formats Telegram notifications for actionable/HIGH events and lists all pending in /show events with HIGH first', () => {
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
        actionSeverity: 'HIGH',
        actionSummary: 'Atenção grave: votação de fusão — avalie relação de troca e recesso.',
        alreadyAppliedOrderId: null,
        alreadyAppliedOrderSummary: null,
      },
    };
    const infoMaterialFact: NotifiableCorporateEvent = {
      id: 'evt-cmig',
      ticker: 'CMIG3',
      type: 'MATERIAL_FACT',
      title: 'Prorrogação das concessões — CMIG3',
      summary: 'Renovação de concessões por 30 anos sem diluição.',
      eventDate: new Date('2026-12-21T12:00:00.000Z'),
      sourceName: 'CVM Dados Abertos (IPE)',
      sourceUrl: 'https://www.rad.cvm.gov.br/doc/cmig',
      suggestedAction: {
        applyOrder: false,
        orderType: null,
        splitFactor: null,
        bonusRatio: null,
        bonusQuantity: null,
        bonusUnitCost: null,
        orderDate: '2026-12-21',
        adjustTargets: false,
        targetFactor: null,
        renameTicker: false,
        newTicker: null,
        suggestedComment: 'Concessões renovadas',
        importanceReason: 'Prorrogação das concessões por 30 anos',
        actionSeverity: 'LOW',
        actionSummary: 'Nenhuma ação necessária — apenas acompanhamento.',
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
      pendingEvents: [infoMaterialFact, mergerEvent, splitEventWithoutReason],
      limitations: [],
      errorMessage: null,
      domain: 'finance.example.com',
    });

    expect(telegramText).toContain('• 🔴 ITUB3 [Alerta grave] — Incorporação: Votação de fusão e incorporação societária');
    expect(telegramText).toContain('• 🔴 WEGE3 [Alerta grave] — Desdobramento 2:1');
    expect(telegramText).not.toContain('CMIG3');
    expect(telegramText).toContain('https://finance.example.com/');
    expect(telegramText).not.toContain('Resumo longo com detalhes completos');
    expect(telegramText).not.toContain('Sugestão:');
    expect(telegramText).not.toContain('https://www.rad.cvm.gov.br/doc/merger');
    expect(telegramText).not.toContain('https://finance.yahoo.com/quote/WEGE3.SA/');

    const stdoutText = formatPendingCorporateEventsStdout(
      [infoMaterialFact, mergerEvent, splitEventWithoutReason],
      null,
    );
    expect(stdoutText).toContain('• 🔴 ITUB3 [Alerta grave] — Incorporação: Votação de fusão e incorporação societária');
    expect(stdoutText).toContain('• 🔴 WEGE3 [Alerta grave] — Desdobramento 2:1');
    expect(stdoutText).toContain('• CMIG3 — Fato Relevante: Prorrogação das concessões por 30 anos');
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

  it('groups multiple same-run SANB11 filings into one alert and merges follow-up updates into an existing PENDING event', async () => {
    const createEvent = vi.fn().mockResolvedValue({ id: 'evt-sanb-grouped' });
    const updateEvent = vi.fn().mockResolvedValue({});
    const sanbInvestment = {
      id: 'inv-sanb',
      ticker: 'SANB11',
      type: 'STOCK',
      sector: 'Bancos',
      cvmCode: '20532',
      cnpj: '90400888000142',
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
          price: dec(28),
          orderDate: new Date('2026-01-10T12:00:00.000Z'),
          createdAt: new Date('2026-01-10T12:00:00.000Z'),
        },
      ],
    };

    const fakeDbSameRun = {
      corporateEventCheckRun: {
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({ id: 'run-group-1', startedAt: new Date() }),
        update: vi.fn().mockResolvedValue({}),
      },
      corporateEventCheckSourceLog: {
        createMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      investment: {
        findMany: vi.fn().mockResolvedValue([sanbInvestment]),
      },
      corporateEvent: {
        findMany: vi.fn().mockResolvedValue([]),
        create: createEvent,
        update: updateEvent,
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
    } as unknown as PrismaClient;

    const sameRunSummary = await runCorporateEventCheck(fakeDbSameRun, {
      trigger: 'MANUAL_UI',
      notifyTelegram: false,
      fetchSourcesImpl: vi.fn().mockResolvedValue([
        {
          sourceKey: 'cvm_ipe',
          sourceName: 'CVM Dados Abertos (IPE)',
          status: 'OK',
          httpStatus: 200,
          itemsFetched: 3,
          eventsMatched: 3,
          durationMs: 40,
          warningMessage: null,
          errorMessage: null,
          metadataUpdates: [],
          candidates: [
            {
              investmentId: 'inv-sanb',
              ticker: 'SANB11',
              sourceKey: 'cvm_ipe',
              sourceName: 'CVM Dados Abertos (IPE)',
              sourceUrl: 'https://www.rad.cvm.gov.br/doc/1',
              typeHint: 'MATERIAL_FACT',
              isStructured: false,
              category: 'Fato Relevante',
              title: 'Fato Relevante — Lançamento da Oferta Pública de Ações',
              rawDetails: 'Lançamento oferta pública',
              eventDate: '2026-12-23',
              announcedAt: '2026-12-23T12:00:00.000Z',
              splitFactorHint: null,
              bonusRatioHint: null,
              bonusUnitCostHint: null,
              newTickerHint: null,
              externalProtocolId: 'prot-1',
            },
            {
              investmentId: 'inv-sanb',
              ticker: 'SANB11',
              sourceKey: 'cvm_ipe',
              sourceName: 'CVM Dados Abertos (IPE)',
              sourceUrl: 'https://www.rad.cvm.gov.br/doc/2',
              typeHint: 'MATERIAL_FACT',
              isStructured: false,
              category: 'Comunicado ao Mercado',
              title: 'Aviso ao Mercado — Oferta Pública de Ações',
              rawDetails: 'Aviso complementar sem novidades',
              eventDate: '2026-12-23',
              announcedAt: '2026-12-23T13:00:00.000Z',
              splitFactorHint: null,
              bonusRatioHint: null,
              bonusUnitCostHint: null,
              newTickerHint: null,
              externalProtocolId: 'prot-2',
            },
            {
              investmentId: 'inv-sanb',
              ticker: 'SANB11',
              sourceKey: 'cvm_ipe',
              sourceName: 'CVM Dados Abertos (IPE)',
              sourceUrl: 'https://www.rad.cvm.gov.br/doc/3',
              typeHint: 'MATERIAL_FACT',
              isStructured: false,
              category: 'Fato Relevante',
              title: 'Fato Relevante — Precificação da Oferta Pública de Ações',
              rawDetails: 'Precificação em R$ 28,50',
              eventDate: '2026-12-26',
              announcedAt: '2026-12-26T12:00:00.000Z',
              splitFactorHint: null,
              bonusRatioHint: null,
              bonusUnitCostHint: null,
              newTickerHint: null,
              externalProtocolId: 'prot-3',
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
            fingerprint: 'corp:inv-sanb:cvm_ipe:prot-1',
            investmentId: 'inv-sanb',
            isImportant: true,
            type: 'MATERIAL_FACT',
            title: 'Fato Relevante — Lançamento da Oferta Pública de Ações',
            summary: 'Lançamento da oferta pública.',
            eventDate: '2026-12-23',
            announcedAt: '2026-12-23T12:00:00.000Z',
            sourceName: 'CVM Dados Abertos (IPE)',
            sourceUrl: 'https://www.rad.cvm.gov.br/doc/1',
            aiConfidence: 'HIGH',
            themeKey: 'oferta-publica-acoes',
            updateSummary: 'Lançamento da oferta pública de ações.',
            hasNewUpdate: true,
            suggestedAction: {
              applyOrder: false,
              orderType: null,
              splitFactor: null,
              bonusRatio: null,
              bonusQuantity: null,
              bonusUnitCost: null,
              orderDate: '2026-12-23',
              adjustTargets: false,
              targetFactor: null,
              renameTicker: false,
              newTicker: null,
              suggestedComment: 'Lançamento',
              alreadyAppliedOrderId: null,
              alreadyAppliedOrderSummary: null,
            },
          },
          {
            fingerprint: 'corp:inv-sanb:cvm_ipe:prot-2',
            investmentId: 'inv-sanb',
            isImportant: true,
            type: 'MATERIAL_FACT',
            title: 'Aviso ao Mercado — Oferta Pública de Ações',
            summary: 'Aviso complementar.',
            eventDate: '2026-12-23',
            announcedAt: '2026-12-23T13:00:00.000Z',
            sourceName: 'CVM Dados Abertos (IPE)',
            sourceUrl: 'https://www.rad.cvm.gov.br/doc/2',
            aiConfidence: 'HIGH',
            themeKey: 'oferta-publica-acoes',
            updateSummary: '',
            hasNewUpdate: false,
            suggestedAction: {
              applyOrder: false,
              orderType: null,
              splitFactor: null,
              bonusRatio: null,
              bonusQuantity: null,
              bonusUnitCost: null,
              orderDate: '2026-12-23',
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
            fingerprint: 'corp:inv-sanb:cvm_ipe:prot-3',
            investmentId: 'inv-sanb',
            isImportant: true,
            type: 'MATERIAL_FACT',
            title: 'Oferta Pública de Ações — Precificação',
            summary: 'Oferta precificada em R$ 28,50 por unit.',
            eventDate: '2026-12-26',
            announcedAt: '2026-12-26T12:00:00.000Z',
            sourceName: 'CVM Dados Abertos (IPE)',
            sourceUrl: 'https://www.rad.cvm.gov.br/doc/3',
            aiConfidence: 'HIGH',
            themeKey: 'oferta-publica-acoes',
            updateSummary: 'Precificação definida em R$ 28,50 por unit.',
            hasNewUpdate: true,
            suggestedAction: {
              applyOrder: false,
              orderType: null,
              splitFactor: null,
              bonusRatio: null,
              bonusQuantity: null,
              bonusUnitCost: null,
              orderDate: '2026-12-26',
              adjustTargets: false,
              targetFactor: null,
              renameTicker: false,
              newTicker: null,
              suggestedComment: 'Precificação',
              importanceReason: 'Atualização da oferta pública: precificação em R$ 28,50',
              alreadyAppliedOrderId: null,
              alreadyAppliedOrderSummary: null,
            },
          },
        ],
      }),
    });

    expect(sameRunSummary.newAlertsCount).toBe(1);
    expect(createEvent).toHaveBeenCalledTimes(1);
    expect(createEvent).toHaveBeenCalledWith({
      data: expect.objectContaining({
        themeKey: 'oferta-publica-acoes',
        sourceFingerprints: [
          'corp:inv-sanb:cvm_ipe:prot-1',
          'corp:inv-sanb:cvm_ipe:prot-2',
          'corp:inv-sanb:cvm_ipe:prot-3',
        ],
        title: 'Oferta Pública de Ações — Precificação',
      }),
    });

    // Follow-up run: prot-1 is already absorbed (skipped), prot-4 brings a material update
    // -> merges into existing PENDING event and resets notifiedAt so Telegram alerts the update.
    const updateExisting = vi.fn().mockResolvedValue({});
    const createFollowup = vi.fn();
    const analyzeFollowup = vi.fn().mockResolvedValue({
      provider: 'gemini',
      modelUsed: 'gemini-3.5-flash-lite',
      aiStatus: 'OK',
      aiErrorMessage: null,
      limitations: [],
      events: [
        {
          fingerprint: 'corp:inv-sanb:cvm_ipe:prot-4',
          investmentId: 'inv-sanb',
          isImportant: true,
          type: 'MATERIAL_FACT',
          title: 'Oferta Pública de Ações — Encerramento',
          summary: 'Oferta pública encerrada com captação total.',
          eventDate: '2026-12-28',
          announcedAt: '2026-12-28T12:00:00.000Z',
          sourceName: 'CVM Dados Abertos (IPE)',
          sourceUrl: 'https://www.rad.cvm.gov.br/doc/4',
          aiConfidence: 'HIGH',
          themeKey: 'oferta-publica-acoes',
          mergeIntoEventId: 'evt-sanb-grouped',
          updateSummary: 'Encerramento da oferta pública anunciado.',
          hasNewUpdate: true,
          suggestedAction: {
            applyOrder: false,
            orderType: null,
            splitFactor: null,
            bonusRatio: null,
            bonusQuantity: null,
            bonusUnitCost: null,
            orderDate: '2026-12-28',
            adjustTargets: false,
            targetFactor: null,
            renameTicker: false,
            newTicker: null,
            suggestedComment: 'Encerramento',
            importanceReason: 'Atualização: encerramento da oferta pública',
            alreadyAppliedOrderId: null,
            alreadyAppliedOrderSummary: null,
          },
        },
      ],
    });

    const fakeDbFollowup = {
      corporateEventCheckRun: {
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({ id: 'run-group-2', startedAt: new Date() }),
        update: vi.fn().mockResolvedValue({}),
      },
      corporateEventCheckSourceLog: {
        createMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      investment: {
        findMany: vi.fn().mockResolvedValue([sanbInvestment]),
      },
      corporateEvent: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'evt-sanb-grouped',
            investmentId: 'inv-sanb',
            fingerprint: 'corp:inv-sanb:cvm_ipe:prot-1',
            themeKey: 'oferta-publica-acoes',
            sourceFingerprints: [
              'corp:inv-sanb:cvm_ipe:prot-1',
              'corp:inv-sanb:cvm_ipe:prot-2',
              'corp:inv-sanb:cvm_ipe:prot-3',
            ],
            type: 'MATERIAL_FACT',
            status: 'PENDING',
            title: 'Oferta Pública de Ações — Precificação',
            summary: 'Oferta precificada em R$ 28,50.',
            eventDate: new Date('2026-12-26T12:00:00.000Z'),
            announcedAt: new Date('2026-12-26T12:00:00.000Z'),
            sourceName: 'CVM Dados Abertos (IPE)',
            sourceUrl: 'https://www.rad.cvm.gov.br/doc/3',
            aiConfidence: 'HIGH',
            updates: [
              {
                fingerprint: 'corp:inv-sanb:cvm_ipe:prot-3',
                date: '2026-12-26',
                title: 'Precificação',
                summary: 'Precificação definida em R$ 28,50 por unit.',
                sourceName: 'CVM Dados Abertos (IPE)',
                sourceUrl: 'https://www.rad.cvm.gov.br/doc/3',
                recordedAt: '2026-12-26T12:00:00.000Z',
              },
            ],
            suggestedAction: null,
            notifiedAt: new Date('2026-12-26T12:30:00.000Z'),
            createdAt: new Date('2026-12-23T12:00:00.000Z'),
          },
        ]),
        create: createFollowup,
        update: updateExisting,
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
    } as unknown as PrismaClient;

    const followupSummary = await runCorporateEventCheck(fakeDbFollowup, {
      trigger: 'SCHEDULED',
      notifyTelegram: false,
      fetchSourcesImpl: vi.fn().mockResolvedValue([
        {
          sourceKey: 'cvm_ipe',
          sourceName: 'CVM Dados Abertos (IPE)',
          status: 'OK',
          httpStatus: 200,
          itemsFetched: 2,
          eventsMatched: 2,
          durationMs: 30,
          warningMessage: null,
          errorMessage: null,
          metadataUpdates: [],
          candidates: [
            {
              investmentId: 'inv-sanb',
              ticker: 'SANB11',
              sourceKey: 'cvm_ipe',
              sourceName: 'CVM Dados Abertos (IPE)',
              sourceUrl: 'https://www.rad.cvm.gov.br/doc/2',
              typeHint: 'MATERIAL_FACT',
              isStructured: false,
              category: 'Comunicado ao Mercado',
              title: 'Aviso ao Mercado — Oferta Pública de Ações',
              rawDetails: 'Already absorbed',
              eventDate: '2026-12-23',
              announcedAt: '2026-12-23T13:00:00.000Z',
              splitFactorHint: null,
              bonusRatioHint: null,
              bonusUnitCostHint: null,
              newTickerHint: null,
              externalProtocolId: 'prot-2',
            },
            {
              investmentId: 'inv-sanb',
              ticker: 'SANB11',
              sourceKey: 'cvm_ipe',
              sourceName: 'CVM Dados Abertos (IPE)',
              sourceUrl: 'https://www.rad.cvm.gov.br/doc/4',
              typeHint: 'MATERIAL_FACT',
              isStructured: false,
              category: 'Fato Relevante',
              title: 'Fato Relevante — Encerramento da Oferta Pública de Ações',
              rawDetails: 'Encerramento',
              eventDate: '2026-12-28',
              announcedAt: '2026-12-28T12:00:00.000Z',
              splitFactorHint: null,
              bonusRatioHint: null,
              bonusUnitCostHint: null,
              newTickerHint: null,
              externalProtocolId: 'prot-4',
            },
          ],
        },
      ]),
      analyzeEventsImpl: analyzeFollowup,
    });

    // prot-2 was already absorbed in sourceFingerprints -> only prot-4 was sent to Gemini!
    expect(analyzeFollowup).toHaveBeenCalledTimes(1);
    expect(analyzeFollowup.mock.calls[0]?.[0]).toHaveLength(1);
    expect(analyzeFollowup.mock.calls[0]?.[0]?.[0]?.fingerprint).toBe('corp:inv-sanb:cvm_ipe:prot-4');

    expect(createFollowup).not.toHaveBeenCalled();
    expect(followupSummary.newAlertsCount).toBe(1);
    expect(updateExisting).toHaveBeenCalledWith({
      where: { id: 'evt-sanb-grouped' },
      data: expect.objectContaining({
        title: 'Oferta Pública de Ações — Encerramento',
        notifiedAt: null,
        sourceFingerprints: [
          'corp:inv-sanb:cvm_ipe:prot-1',
          'corp:inv-sanb:cvm_ipe:prot-2',
          'corp:inv-sanb:cvm_ipe:prot-3',
          'corp:inv-sanb:cvm_ipe:prot-4',
        ],
      }),
    });
  });

  it('consolidates legacy ungrouped PENDING events for the same ticker and preserves notifiedAt when already notified', async () => {
    const txUpdate = vi.fn().mockResolvedValue({});
    const txDeleteMany = vi.fn().mockResolvedValue({ count: 1 });
    const fakeDb = {
      $transaction: vi.fn(async (fn: (client: unknown) => Promise<unknown>) =>
        fn({
          corporateEvent: {
            update: txUpdate,
            deleteMany: txDeleteMany,
          },
        }),
      ),
      corporateEventCheckRun: {
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({ id: 'run-legacy', startedAt: new Date() }),
        update: vi.fn().mockResolvedValue({}),
      },
      corporateEventCheckSourceLog: {
        createMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      investment: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'inv-sanb',
            ticker: 'SANB11',
            type: 'STOCK',
            sector: 'Bancos',
            cvmCode: '20532',
            cnpj: '90400888000142',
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
                quantity: dec(50),
                price: dec(28),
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
            id: 'evt-legacy-1',
            investmentId: 'inv-sanb',
            fingerprint: 'corp:inv-sanb:cvm_ipe:old-1',
            themeKey: null,
            sourceFingerprints: ['corp:inv-sanb:cvm_ipe:old-1'],
            type: 'MATERIAL_FACT',
            status: 'PENDING',
            title: 'Fato Relevante — Lançamento da Oferta Pública de Ações',
            summary: 'Lançamento da oferta pública.',
            eventDate: new Date('2026-12-23T12:00:00.000Z'),
            announcedAt: new Date('2026-12-23T12:00:00.000Z'),
            sourceName: 'CVM Dados Abertos (IPE)',
            sourceUrl: 'https://www.rad.cvm.gov.br/doc/old-1',
            aiConfidence: 'HIGH',
            updates: null,
            suggestedAction: null,
            notifiedAt: new Date('2026-12-23T12:30:00.000Z'),
            createdAt: new Date('2026-12-23T12:00:00.000Z'),
          },
          {
            id: 'evt-legacy-2',
            investmentId: 'inv-sanb',
            fingerprint: 'corp:inv-sanb:cvm_ipe:old-2',
            themeKey: null,
            sourceFingerprints: ['corp:inv-sanb:cvm_ipe:old-2'],
            type: 'MATERIAL_FACT',
            status: 'PENDING',
            title: 'Fato Relevante — Precificação da Oferta Pública de Ações',
            summary: 'Precificação definida em R$ 28,50.',
            eventDate: new Date('2026-12-26T12:00:00.000Z'),
            announcedAt: new Date('2026-12-26T12:00:00.000Z'),
            sourceName: 'CVM Dados Abertos (IPE)',
            sourceUrl: 'https://www.rad.cvm.gov.br/doc/old-2',
            aiConfidence: 'HIGH',
            updates: null,
            suggestedAction: null,
            notifiedAt: new Date('2026-12-26T12:30:00.000Z'),
            createdAt: new Date('2026-12-26T12:00:00.000Z'),
          },
        ]),
        update: vi.fn().mockResolvedValue({}),
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
    } as unknown as PrismaClient;

    await runCorporateEventCheck(fakeDb, {
      trigger: 'MANUAL_UI',
      notifyTelegram: false,
      fetchSourcesImpl: vi.fn().mockResolvedValue([]),
      consolidatePendingEventsImpl: vi.fn().mockResolvedValue({
        limitations: [],
        decisions: [
          {
            eventId: 'evt-legacy-1',
            themeKey: 'oferta-publica-acoes',
            updateSummary: 'Lançamento da oferta pública de ações.',
            hasNewUpdate: true,
            consolidatedTitle: 'Oferta Pública de Ações',
            consolidatedSummary: 'Lançamento da oferta.',
            importanceReason: '',
            actionSeverity: null,
            actionSummary: '',
          },
          {
            eventId: 'evt-legacy-2',
            themeKey: 'oferta-publica-acoes',
            updateSummary: 'Precificação definida em R$ 28,50.',
            hasNewUpdate: true,
            consolidatedTitle: 'Oferta Pública de Ações — Precificação',
            consolidatedSummary: 'Precificação da oferta definida em R$ 28,50.',
            importanceReason: 'Atualização da oferta pública: precificação em R$ 28,50',
            actionSeverity: 'MEDIUM',
            actionSummary: 'Atenção: verifique o preço da oferta e eventual diluição.',
          },
        ],
      }),
    });

    expect(txUpdate).toHaveBeenCalledWith({
      where: { id: 'evt-legacy-1' },
      data: expect.objectContaining({
        themeKey: 'oferta-publica-acoes',
        title: 'Oferta Pública de Ações — Precificação',
        sourceFingerprints: [
          'corp:inv-sanb:cvm_ipe:old-1',
          'corp:inv-sanb:cvm_ipe:old-2',
        ],
        notifiedAt: new Date('2026-12-26T12:30:00.000Z'),
      }),
    });
    expect(txDeleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['evt-legacy-2'] }, status: 'PENDING' },
    });
  });

  it('uses latest update summary in Telegram text when importanceReason is absent on a grouped event', () => {
    const groupedEvent: NotifiableCorporateEvent = {
      id: 'evt-sanb',
      ticker: 'SANB11',
      type: 'MATERIAL_FACT',
      title: 'Oferta Pública de Ações',
      summary: 'Resumo completo',
      eventDate: new Date('2026-12-26T12:00:00.000Z'),
      sourceName: 'CVM Dados Abertos (IPE)',
      sourceUrl: 'https://www.rad.cvm.gov.br/doc/3',
      updates: [
        {
          fingerprint: 'fp-2',
          date: '2026-12-26',
          title: 'Precificação',
          summary: 'Precificação definida em R$ 28,50 por unit',
          sourceName: 'CVM Dados Abertos (IPE)',
          sourceUrl: 'https://www.rad.cvm.gov.br/doc/3',
          recordedAt: '2026-12-26T12:00:00.000Z',
        },
        {
          fingerprint: 'fp-1',
          date: '2026-12-23',
          title: 'Lançamento',
          summary: 'Lançamento da oferta pública de ações',
          sourceName: 'CVM Dados Abertos (IPE)',
          sourceUrl: 'https://www.rad.cvm.gov.br/doc/1',
          recordedAt: '2026-12-23T12:00:00.000Z',
        },
      ],
      suggestedAction: {
        applyOrder: false,
        orderType: null,
        splitFactor: null,
        bonusRatio: null,
        bonusQuantity: null,
        bonusUnitCost: null,
        orderDate: null,
        adjustTargets: false,
        targetFactor: null,
        renameTicker: false,
        newTicker: null,
        suggestedComment: '',
        actionSeverity: 'HIGH',
        actionSummary: 'Atenção grave: oferta com diluição relevante.',
        alreadyAppliedOrderId: null,
        alreadyAppliedOrderSummary: null,
      },
    };

    const text = buildCorporateEventNotificationText({
      runStatus: 'SUCCESS',
      pendingEvents: [groupedEvent],
      limitations: [],
      errorMessage: null,
    });
    expect(text).toContain(
      '• 🔴 SANB11 [Alerta grave] — Fato Relevante (Atualização): Precificação definida em R$ 28,50 por unit',
    );
  });

  it('skips Telegram notification and avoids re-analyzing already-classified LOW informational events', async () => {
    const updateManyEvents = vi.fn().mockResolvedValue({ count: 0 });
    const analyzeMock = vi.fn();
    const tgFetch = vi.fn();

    const lowEventRow = {
      id: 'evt-cmig-low',
      investmentId: 'inv-cmig',
      fingerprint: 'corp:inv-cmig:cvm_ipe:prot-concession',
      themeKey: 'concessoes-uhe',
      sourceFingerprints: ['corp:inv-cmig:cvm_ipe:prot-concession'],
      type: 'MATERIAL_FACT',
      status: 'PENDING',
      title: 'Prorrogação das concessões por 30 anos',
      summary: 'Evento positivo de longo prazo, exigindo apenas monitoramento.',
      eventDate: new Date('2026-12-21T12:00:00.000Z'),
      announcedAt: null,
      sourceName: 'CVM Dados Abertos (IPE)',
      sourceUrl: 'https://www.rad.cvm.gov.br/doc/cmig',
      aiConfidence: 'HIGH',
      updates: [],
      suggestedAction: {
        applyOrder: false,
        orderType: null,
        splitFactor: null,
        bonusRatio: null,
        bonusQuantity: null,
        bonusUnitCost: null,
        orderDate: '2026-12-21',
        adjustTargets: false,
        targetFactor: null,
        renameTicker: false,
        newTicker: null,
        suggestedComment: 'Concessões renovadas',
        importanceReason: 'Prorrogação das concessões',
        actionSeverity: 'LOW',
        actionSummary: 'Nenhuma ação necessária — apenas acompanhamento.',
        alreadyAppliedOrderId: null,
        alreadyAppliedOrderSummary: null,
      },
      notifiedAt: null,
      createdAt: new Date('2026-12-21T12:00:00.000Z'),
      investment: { ticker: 'CMIG3' },
    };

    const fakeDb = {
      corporateEventCheckRun: {
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({ id: 'run-silent', startedAt: new Date() }),
        update: vi.fn().mockResolvedValue({}),
      },
      corporateEventCheckSourceLog: {
        createMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      investment: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'inv-cmig',
            ticker: 'CMIG3',
            type: 'STOCK',
            sector: 'Energia',
            cvmCode: '2453',
            cnpj: '17155730000164',
            archivedAt: null,
            monitorCorporateEvents: true,
            targetBuyPrice: null,
            targetSellPrice: null,
            targetBuyQuantity: null,
            targetSellQuantity: null,
            orders: [],
          },
        ]),
      },
      corporateEvent: {
        findMany: vi.fn().mockResolvedValue([lowEventRow]),
        updateMany: updateManyEvents,
      },
    } as unknown as PrismaClient;

    const summary = await runCorporateEventCheck(fakeDb, {
      trigger: 'SCHEDULED',
      notifyTelegram: true,
      allowEmailFallback: false,
      fetchSourcesImpl: vi.fn().mockResolvedValue([
        {
          sourceKey: 'cvm_ipe',
          sourceName: 'CVM Dados Abertos (IPE)',
          status: 'OK',
          httpStatus: 200,
          itemsFetched: 1,
          eventsMatched: 1,
          durationMs: 25,
          warningMessage: null,
          errorMessage: null,
          metadataUpdates: [],
          candidates: [
            {
              investmentId: 'inv-cmig',
              ticker: 'CMIG3',
              sourceKey: 'cvm_ipe',
              sourceName: 'CVM Dados Abertos (IPE)',
              sourceUrl: 'https://www.rad.cvm.gov.br/doc/cmig',
              typeHint: 'MATERIAL_FACT',
              isStructured: false,
              category: 'Fato Relevante',
              title: 'Prorrogação das concessões por 30 anos',
              rawDetails: 'Prorrogação das concessões.',
              eventDate: '2026-12-21',
              announcedAt: null,
              splitFactorHint: null,
              bonusRatioHint: null,
              bonusUnitCostHint: null,
              newTickerHint: null,
              externalProtocolId: 'prot-concession',
            },
          ],
        },
      ]),
      analyzeEventsImpl: analyzeMock,
      notificationOptions: {
        botToken: 'tok',
        chatId: '123',
        fetchImpl: tgFetch as unknown as typeof fetch,
      },
    });

    // Already analyzed with actionSeverity -> skipped from Gemini re-analysis
    expect(analyzeMock).not.toHaveBeenCalled();
    // Informational LOW event -> silent on Telegram and keeps notifiedAt = null
    expect(summary.telegramNotified).toBe(false);
    expect(tgFetch).not.toHaveBeenCalled();
    expect(updateManyEvents).not.toHaveBeenCalled();
  });

  it('re-analyzes existing PENDING KEYWORD_ONLY events outside the 14-day fetch window (and grouped ones), upgrading valid events and auto-dismissing false positives', async () => {
    const saprFp = 'corp:inv-sapr:cvm_ipe:sapr-old-1';
    const axiaFp1 = 'corp:inv-axia:cvm_ipe:axia-deb-1';
    const axiaFp2 = 'corp:inv-axia:cvm_ipe:axia-deb-2';

    const existingPendingRows = [
      {
        id: 'evt-sapr',
        investmentId: 'inv-sapr',
        fingerprint: saprFp,
        themeKey: 'bonificacao',
        sourceFingerprints: [saprFp],
        type: 'BONUS',
        status: 'PENDING',
        title: 'Assembleia — AGE — Aumento do Capital Social sem bonificação de ações',
        summary:
          'Classificado apenas por palavras-chave (análise por IA indisponível neste ciclo). Assunto: Capitalização sem bonificação.\nVerifique no link da fonte o que pode mudar (quantidade/ticker, diluição, valores, datas e direitos do investidor).',
        eventDate: new Date('2026-12-16T12:00:00.000Z'),
        announcedAt: null,
        sourceName: 'CVM Dados Abertos (IPE)',
        sourceUrl: 'https://www.rad.cvm.gov.br/ENET/frmDownloadDocumento.aspx?numProtocolo=1601396',
        aiConfidence: 'KEYWORD_ONLY',
        updates: null,
        suggestedAction: { applyOrder: false, orderType: 'BONUS' },
        notifiedAt: new Date('2026-12-29T15:34:37.132Z'),
        createdAt: new Date('2026-12-29T15:34:20.000Z'),
      },
      {
        id: 'evt-axia',
        investmentId: 'inv-axia',
        fingerprint: axiaFp1,
        themeKey: 'liquidacao-fundo',
        sourceFingerprints: [axiaFp1, axiaFp2],
        type: 'OTHER',
        status: 'PENDING',
        title: 'Comunicado ao Mercado — Liquidação da 16ª Emissão de Debêntures',
        summary:
          'Classificado apenas por palavras-chave (análise por IA indisponível neste ciclo). Liquidação de debêntures.',
        eventDate: new Date('2026-12-21T12:00:00.000Z'),
        announcedAt: null,
        sourceName: 'CVM Dados Abertos (IPE)',
        sourceUrl: 'https://www.rad.cvm.gov.br/ENET/frmDownloadDocumento.aspx?numProtocolo=1603478',
        aiConfidence: 'KEYWORD_ONLY',
        updates: null,
        suggestedAction: { applyOrder: false, orderType: null },
        notifiedAt: new Date('2026-12-28T15:35:07.825Z'),
        createdAt: new Date('2026-12-28T15:35:07.450Z'),
      },
    ];

    const updateEventMock = vi.fn().mockResolvedValue({});
    const analyzeMock = vi.fn().mockImplementation(async (candidates) => ({
      provider: 'gemini',
      modelUsed: 'gemini-3.5-flash-lite',
      aiStatus: 'OK',
      aiErrorMessage: null,
      limitations: [],
      events: candidates.map((c: { fingerprint: string; investmentId: string; sourceUrl: string | null }) =>
        c.fingerprint === saprFp
          ? {
              fingerprint: saprFp,
              investmentId: 'inv-sapr',
              isImportant: true,
              isStructured: false,
              type: 'VOTING',
              title: 'AGE: Capitalização de Reservas sem Bonificação',
              summary: 'Capitalização interna sem emissão de novas ações ou diluição.',
              eventDate: '2026-12-16',
              announcedAt: null,
              sourceName: 'CVM Dados Abertos (IPE)',
              sourceUrl: c.sourceUrl,
              aiConfidence: 'HIGH',
              themeKey: 'capitalizacao-reservas',
              mergeIntoEventId: null,
              updateSummary: 'Aprovada capitalização sem bonificação',
              hasNewUpdate: true,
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
                suggestedComment: 'Capitalização sem bonificação.',
                importanceReason: 'Capitalização de reservas sem emissão de ações',
                actionSeverity: 'LOW',
                actionSummary: 'Monitoramento: sem ação necessária.',
                alreadyAppliedOrderId: null,
                alreadyAppliedOrderSummary: null,
              },
            }
          : {
              fingerprint: axiaFp1,
              investmentId: 'inv-axia',
              isImportant: false,
              isStructured: false,
              type: 'OTHER',
              title: 'Liquidação de Debêntures',
              summary: 'Liquidação rotineira de emissão de debêntures.',
              eventDate: '2026-12-21',
              announcedAt: null,
              sourceName: 'CVM Dados Abertos (IPE)',
              sourceUrl: c.sourceUrl,
              aiConfidence: 'HIGH',
              themeKey: 'emissao-debentures',
              mergeIntoEventId: null,
              updateSummary: '',
              hasNewUpdate: false,
              suggestedAction: {
                applyOrder: false,
                orderType: null,
                splitFactor: null,
                bonusRatio: null,
                bonusQuantity: null,
                bonusUnitCost: null,
                orderDate: '2026-12-21',
                adjustTargets: false,
                targetFactor: null,
                renameTicker: false,
                newTicker: null,
                suggestedComment: '',
                importanceReason: 'Emissão rotineira de debêntures',
                actionSeverity: 'LOW',
                actionSummary: 'Sem impacto societário.',
                alreadyAppliedOrderId: null,
                alreadyAppliedOrderSummary: null,
              },
            },
      ),
    }));

    const fakeDb = {
      corporateEventCheckRun: {
        findFirst: vi.fn().mockResolvedValue(null),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        create: vi.fn().mockResolvedValue({ id: 'run-retry-kw', startedAt: new Date() }),
        update: vi.fn().mockResolvedValue({}),
      },
      corporateEventCheckSourceLog: {
        createMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      investment: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'inv-sapr',
            ticker: 'SAPR11',
            type: 'STOCK',
            sector: 'Saneamento',
            cvmCode: '18627',
            cnpj: null,
            archivedAt: null,
            monitorCorporateEvents: true,
            targetBuyPrice: null,
            targetSellPrice: null,
            targetBuyQuantity: null,
            targetSellQuantity: null,
            orders: [],
          },
          {
            id: 'inv-axia',
            ticker: 'AXIA7',
            type: 'STOCK',
            sector: 'Energia',
            cvmCode: '2437',
            cnpj: null,
            archivedAt: null,
            monitorCorporateEvents: true,
            targetBuyPrice: null,
            targetSellPrice: null,
            targetBuyQuantity: null,
            targetSellQuantity: null,
            orders: [],
          },
        ]),
      },
      corporateEvent: {
        findMany: vi.fn().mockResolvedValue(existingPendingRows),
        update: updateEventMock,
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
    } as unknown as PrismaClient;

    // Sources return ZERO candidates (simulating both events aged past 14-day CVM lookback)
    const summary = await runCorporateEventCheck(fakeDb, {
      trigger: 'MANUAL_UI',
      notifyTelegram: false,
      fetchSourcesImpl: vi.fn().mockResolvedValue([
        {
          sourceKey: 'cvm_ipe',
          sourceName: 'CVM Dados Abertos (IPE)',
          status: 'OK',
          httpStatus: 200,
          itemsFetched: 0,
          eventsMatched: 0,
          durationMs: 15,
          warningMessage: null,
          errorMessage: null,
          metadataUpdates: [],
          candidates: [],
        },
      ]),
      analyzeEventsImpl: analyzeMock,
    });

    expect(summary.status).toBe('SUCCESS');
    expect(analyzeMock).toHaveBeenCalledTimes(1);
    const analyzedCandidates = analyzeMock.mock.calls[0]?.[0] as Array<{
      fingerprint: string;
      rawDetails: string;
      typeHint: string | null;
    }>;
    expect(analyzedCandidates.map((c) => c.fingerprint).sort()).toEqual([axiaFp1, saprFp].sort());
    const saprCand = analyzedCandidates.find((c) => c.fingerprint === saprFp);
    expect(saprCand?.typeHint).toBeNull();
    expect(saprCand?.rawDetails).not.toContain('Classificado apenas por palavras-chave');

    // AXIA7 false positive auto-dismissed despite notifiedAt !== null
    expect(updateEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'evt-axia' },
        data: expect.objectContaining({ status: 'DISMISSED' }),
      }),
    );

    // SAPR11 upgraded in-place to VOTING + HIGH confidence
    expect(updateEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'evt-sapr' },
        data: expect.objectContaining({
          type: 'VOTING',
          aiConfidence: 'HIGH',
          title: 'AGE: Capitalização de Reservas sem Bonificação',
        }),
      }),
    );
  });

  it('deletes an absorbed PENDING KEYWORD_ONLY row atomically when Gemini merges it into another PENDING event, and skips redundant DB writes when a KEYWORD_ONLY retry fails again', async () => {
    const primaryFp = 'corp:inv-azza:cvm_ipe:azza-main';
    const retryFp = 'corp:inv-azza:cvm_ipe:azza-kw-1';
    const retrySecondaryFp = 'corp:inv-azza:cvm_ipe:azza-kw-2';
    const stillFailingFp = 'corp:inv-sapr:cvm_ipe:sapr-kw';

    const existingRows = [
      {
        id: 'evt-azza-main',
        investmentId: 'inv-azza',
        fingerprint: primaryFp,
        themeKey: 'cisao-soma-azzas',
        sourceFingerprints: [primaryFp],
        type: 'INCORPORATION',
        status: 'PENDING',
        title: 'Cisão parcial do Grupo Soma e incorporação pela Azzas',
        summary: 'Proposta de incorporação de parcela cindida.',
        eventDate: new Date('2026-12-20T12:00:00.000Z'),
        announcedAt: null,
        sourceName: 'CVM Dados Abertos (IPE)',
        sourceUrl: 'https://www.rad.cvm.gov.br/doc/main',
        aiConfidence: 'HIGH',
        updates: [],
        suggestedAction: { applyOrder: false, orderType: null, actionSeverity: 'MEDIUM' },
        notifiedAt: null,
        createdAt: new Date('2026-12-20T15:00:00.000Z'),
      },
      {
        id: 'evt-azza-kw',
        investmentId: 'inv-azza',
        fingerprint: retryFp,
        themeKey: 'reorganizacao-societaria',
        sourceFingerprints: [retryFp, retrySecondaryFp],
        type: 'INCORPORATION',
        status: 'PENDING',
        title: 'Assembleia — AGE — Ata da Cisão Parcial',
        summary:
          'Classificado apenas por palavras-chave (análise por IA indisponível neste ciclo). Assunto: Ata.\nTrecho do documento: texto antigo\nVerifique no link da fonte o que pode mudar (quantidade/ticker, diluição, valores, datas e direitos do investidor).',
        eventDate: new Date('2026-12-23T12:00:00.000Z'),
        announcedAt: null,
        sourceName: 'CVM Dados Abertos (IPE)',
        sourceUrl: 'https://www.rad.cvm.gov.br/doc/ata',
        aiConfidence: 'KEYWORD_ONLY',
        updates: null,
        suggestedAction: { applyOrder: false, orderType: null },
        notifiedAt: new Date('2026-12-29T15:34:37.132Z'),
        createdAt: new Date('2026-12-29T15:34:20.000Z'),
      },
      {
        id: 'evt-sapr-kw',
        investmentId: 'inv-sapr',
        fingerprint: stillFailingFp,
        themeKey: 'subscricao-emissao',
        sourceFingerprints: [stillFailingFp],
        type: 'VOTING',
        status: 'PENDING',
        title: 'Assembleia — AGE — Aumento de Capital',
        summary:
          'Classificado apenas por palavras-chave (análise por IA indisponível neste ciclo). Aumento de capital.\nTrecho do documento: trecho repetido\nVerifique no link da fonte o que pode mudar (quantidade/ticker, diluição, valores, datas e direitos do investidor).',
        eventDate: new Date('2026-12-16T12:00:00.000Z'),
        announcedAt: null,
        sourceName: 'CVM Dados Abertos (IPE)',
        sourceUrl: 'https://www.rad.cvm.gov.br/doc/sapr',
        aiConfidence: 'KEYWORD_ONLY',
        updates: null,
        suggestedAction: { applyOrder: false, orderType: null },
        notifiedAt: new Date('2026-12-29T15:34:37.132Z'),
        createdAt: new Date('2026-12-29T15:34:20.000Z'),
      },
    ];

    const updateEventMock = vi.fn().mockResolvedValue({});
    const deleteManyMock = vi.fn().mockResolvedValue({ count: 1 });
    const analyzeMock = vi.fn().mockImplementation(async (candidates: Array<{ fingerprint: string; rawDetails: string }>) => {
      // Verify old "Trecho do documento:" excerpt was stripped before retry
      const azzaCand = candidates.find((c) => c.fingerprint === retryFp);
      expect(azzaCand?.rawDetails).not.toContain('Trecho do documento:');

      return {
        provider: 'gemini',
        modelUsed: 'gemini-3.5-flash-lite',
        aiStatus: 'PARTIAL',
        aiErrorMessage: 'Simulated partial failure',
        limitations: [],
        events: [
          {
            fingerprint: retryFp,
            investmentId: 'inv-azza',
            isImportant: true,
            isStructured: false,
            type: 'INCORPORATION',
            title: 'Cisão parcial do Grupo Soma e incorporação pela Azzas',
            summary: 'Ata da AGE aprovou a incorporação da parcela cindida.',
            eventDate: '2026-12-23',
            announcedAt: null,
            sourceName: 'CVM Dados Abertos (IPE)',
            sourceUrl: 'https://www.rad.cvm.gov.br/doc/ata',
            aiConfidence: 'HIGH',
            themeKey: 'cisao-soma-azzas',
            mergeIntoEventId: 'evt-azza-main',
            updateSummary: 'AGE aprovou a incorporação',
            hasNewUpdate: true,
            suggestedAction: {
              applyOrder: false,
              orderType: null,
              splitFactor: null,
              bonusRatio: null,
              bonusQuantity: null,
              bonusUnitCost: null,
              orderDate: '2026-12-23',
              adjustTargets: false,
              targetFactor: null,
              renameTicker: false,
              newTicker: null,
              suggestedComment: 'Aprovado em AGE.',
              importanceReason: 'Incorporação aprovada',
              actionSeverity: 'MEDIUM',
              actionSummary: 'Atenção: acompanhe a conclusão.',
              alreadyAppliedOrderId: null,
              alreadyAppliedOrderSummary: null,
            },
          },
          {
            fingerprint: stillFailingFp,
            investmentId: 'inv-sapr',
            isImportant: true,
            isStructured: false,
            type: 'VOTING',
            title: 'Assembleia — AGE — Aumento de Capital',
            summary: 'Classificado apenas por palavras-chave (análise por IA indisponível neste ciclo).',
            eventDate: '2026-12-16',
            announcedAt: null,
            sourceName: 'CVM Dados Abertos (IPE)',
            sourceUrl: 'https://www.rad.cvm.gov.br/doc/sapr',
            aiConfidence: 'KEYWORD_ONLY',
            themeKey: 'subscricao-emissao',
            mergeIntoEventId: null,
            updateSummary: 'Assembleia — AGE — Aumento de Capital',
            hasNewUpdate: true,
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
              suggestedComment: 'Fallback',
              importanceReason: null,
              actionSeverity: 'MEDIUM',
              actionSummary: 'Confira o documento.',
              alreadyAppliedOrderId: null,
              alreadyAppliedOrderSummary: null,
            },
          },
        ],
      };
    });

    const corporateEventDelegate = {
      findMany: vi.fn().mockResolvedValue(existingRows),
      update: updateEventMock,
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      deleteMany: deleteManyMock,
    };

    const fakeDb = {
      $transaction: vi.fn().mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({ corporateEvent: corporateEventDelegate }),
      ),
      corporateEventCheckRun: {
        findFirst: vi.fn().mockResolvedValue(null),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        create: vi.fn().mockResolvedValue({ id: 'run-merge-kw', startedAt: new Date() }),
        update: vi.fn().mockResolvedValue({}),
      },
      corporateEventCheckSourceLog: {
        createMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      investment: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'inv-azza',
            ticker: 'AZZA3',
            type: 'STOCK',
            sector: 'Varejo',
            cvmCode: '22349',
            cnpj: null,
            archivedAt: null,
            monitorCorporateEvents: true,
            targetBuyPrice: null,
            targetSellPrice: null,
            targetBuyQuantity: null,
            targetSellQuantity: null,
            orders: [],
          },
          {
            id: 'inv-sapr',
            ticker: 'SAPR11',
            type: 'STOCK',
            sector: 'Saneamento',
            cvmCode: '18627',
            cnpj: null,
            archivedAt: null,
            monitorCorporateEvents: true,
            targetBuyPrice: null,
            targetSellPrice: null,
            targetBuyQuantity: null,
            targetSellQuantity: null,
            orders: [],
          },
        ]),
      },
      corporateEvent: corporateEventDelegate,
    } as unknown as PrismaClient;

    await runCorporateEventCheck(fakeDb, {
      trigger: 'MANUAL_UI',
      notifyTelegram: false,
      fetchSourcesImpl: vi.fn().mockResolvedValue([
        {
          sourceKey: 'cvm_ipe',
          sourceName: 'CVM Dados Abertos (IPE)',
          status: 'OK',
          httpStatus: 200,
          itemsFetched: 0,
          eventsMatched: 0,
          durationMs: 10,
          warningMessage: null,
          errorMessage: null,
          metadataUpdates: [],
          candidates: [],
        },
      ]),
      analyzeEventsImpl: analyzeMock,
    });

    // Merge target absorbed ALL fingerprints from evt-azza-kw and deleted evt-azza-kw atomically
    expect(updateEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'evt-azza-main' },
        data: expect.objectContaining({
          sourceFingerprints: expect.arrayContaining([primaryFp, retryFp, retrySecondaryFp]),
        }),
      }),
    );
    expect(deleteManyMock).toHaveBeenCalledWith({
      where: { id: { in: ['evt-azza-kw'] }, status: 'PENDING' },
    });

    // Still-failing KEYWORD_ONLY event (evt-sapr-kw) was NOT redundantly updated in the DB
    expect(updateEventMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'evt-sapr-kw' } }),
    );
  });
});
