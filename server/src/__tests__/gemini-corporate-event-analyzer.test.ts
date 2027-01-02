import { describe, expect, it, vi } from 'vitest';
import {
  analyzeCorporateEventsWithGemini,
  buildCorporateEventSystemInstruction,
  buildTickerAwareBatches,
  consolidatePendingEventsWithGemini,
  DEFAULT_GEMINI_FALLBACK_MODEL,
  DEFAULT_GEMINI_PRIMARY_MODEL,
} from '../services/corporate-events/gemini-corporate-event-analyzer.js';
import type { DeduplicatedCandidate } from '../services/corporate-events/event-prefilter.js';
import type {
  ExistingPendingCorporateEventContext,
  MonitoredInvestmentTarget,
} from '../types/corporate-event.js';

function makeTarget(overrides: Partial<MonitoredInvestmentTarget> = {}): MonitoredInvestmentTarget {
  return {
    id: 'inv-1',
    ticker: 'ITUB3',
    sector: 'Bancos',
    cvmCode: '19348',
    cnpj: '60872504000123',
    monitorCorporateEvents: false,
    positionQuantity: 100,
    positionAveragePrice: 30,
    targetBuyPrice: 28,
    targetSellPrice: 36,
    targetBuyQuantity: 20,
    targetSellQuantity: null,
    existingOrders: [],
    ...overrides,
  };
}

function makeCandidate(overrides: Partial<DeduplicatedCandidate> = {}): DeduplicatedCandidate {
  return {
    fingerprint: 'corp:inv-1:SPLIT:2026-12-15:2.0000',
    investmentId: 'inv-1',
    ticker: 'ITUB3',
    sourceKey: 'yahoo_splits',
    sourceName: 'Yahoo Finance Splits',
    sourceUrl: 'https://finance.yahoo.com/quote/ITUB3.SA/',
    typeHint: 'SPLIT',
    isStructured: true,
    category: 'SPLIT',
    title: 'Desdobramento 2:1 — ITUB3',
    rawDetails: 'Yahoo Finance reported Desdobramento 2:1',
    eventDate: '2026-12-15',
    announcedAt: null,
    splitFactorHint: 2,
    bonusRatioHint: null,
    bonusUnitCostHint: null,
    newTickerHint: null,
    externalProtocolId: null,
    mergedSources: ['Yahoo Finance Splits'],
    ...overrides,
  };
}

function makeGeminiOkResponse(eventsPayload: unknown): Response {
  return new Response(
    JSON.stringify({
      candidates: [
        {
          content: {
            parts: [{ text: JSON.stringify({ events: eventsPayload }) }],
          },
        },
      ],
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

describe('analyzeCorporateEventsWithGemini', () => {
  it('parses structured Gemini JSON and enriches suggestedAction with duplicate-order check', async () => {
    const target = makeTarget({
      existingOrders: [
        { id: 'ord-existing', type: 'SPLIT', quantity: 2, price: 0, orderDate: '2026-12-14' },
      ],
    });
    const candidate = makeCandidate();
    const fetchMock = vi.fn().mockResolvedValueOnce(
      makeGeminiOkResponse([
        {
          fingerprint: candidate.fingerprint,
          isImportant: true,
          type: 'SPLIT',
          confidence: 'HIGH',
          title: 'Desdobramento 2:1 de ITUB3',
          summary: 'Ações serão desdobradas na proporção 2 para 1.',
          eventDate: '2026-12-15',
          suggestedAction: {
            applyOrder: true,
            orderType: 'SPLIT',
            splitFactor: 2,
            orderDate: '2026-12-15',
            adjustTargets: true,
            targetFactor: 2,
            suggestedComment: '[2026-12-15] Desdobramento 2:1 ITUB3',
          },
        },
      ]),
    );

    const result = await analyzeCorporateEventsWithGemini([candidate], new Map([['inv-1', target]]), {
      apiKey: 'secret-key-123',
      interBatchDelayMs: 0,
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleepImpl: vi.fn().mockResolvedValue(undefined),
    });

    expect(result.aiStatus).toBe('OK');
    expect(result.modelUsed).toBe(DEFAULT_GEMINI_PRIMARY_MODEL);
    expect(result.events).toHaveLength(1);
    expect(result.events[0]?.aiConfidence).toBe('HIGH');
    // Duplicate order within ±5 days forces applyOrder=false and attaches alreadyAppliedOrderId
    expect(result.events[0]?.suggestedAction.alreadyAppliedOrderId).toBe('ord-existing');
    expect(result.events[0]?.suggestedAction.applyOrder).toBe(false);
  });

  it('waits and retries on the SAME primary model on PerMinute 429', async () => {
    const target = makeTarget();
    const candidate = makeCandidate();
    const sleepMock = vi.fn().mockResolvedValue(undefined);

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: {
              message: 'Quota exceeded for GenerateRequestsPerMinutePerProjectPerModel',
              details: [
                {
                  '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
                  violations: [{ quotaId: 'GenerateRequestsPerMinute' }],
                },
                {
                  '@type': 'type.googleapis.com/google.rpc.RetryInfo',
                  retryDelay: '12s',
                },
              ],
            },
          }),
          { status: 429 },
        ),
      )
      .mockResolvedValueOnce(
        makeGeminiOkResponse([
          {
            fingerprint: candidate.fingerprint,
            isImportant: true,
            type: 'SPLIT',
            confidence: 'HIGH',
            title: 'Desdobramento 2:1',
            summary: 'Split 2:1',
            eventDate: '2026-12-15',
            suggestedAction: {
              orderType: 'SPLIT',
              splitFactor: 2,
              adjustTargets: true,
              targetFactor: 2,
            },
          },
        ]),
      );

    const result = await analyzeCorporateEventsWithGemini([candidate], new Map([['inv-1', target]]), {
      apiKey: 'secret-key-123',
      interBatchDelayMs: 0,
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleepImpl: sleepMock,
    });

    expect(result.aiStatus).toBe('OK');
    expect(result.modelUsed).toBe(DEFAULT_GEMINI_PRIMARY_MODEL);
    expect(sleepMock).toHaveBeenCalledWith(14_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain(DEFAULT_GEMINI_PRIMARY_MODEL);
  });

  it('switches to fallback model ONLY on PerDay 429 quota exhaustion', async () => {
    const target = makeTarget();
    const candidate = makeCandidate();

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: {
              message: 'Daily quota reached',
              details: [
                {
                  '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
                  violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel' }],
                },
              ],
            },
          }),
          { status: 429 },
        ),
      )
      .mockResolvedValueOnce(
        makeGeminiOkResponse([
          {
            fingerprint: candidate.fingerprint,
            isImportant: true,
            type: 'SPLIT',
            confidence: 'HIGH',
            title: 'Desdobramento 2:1',
            summary: 'Split 2:1',
            eventDate: '2026-12-15',
          },
        ]),
      );

    const result = await analyzeCorporateEventsWithGemini([candidate], new Map([['inv-1', target]]), {
      apiKey: 'secret-key-123',
      interBatchDelayMs: 0,
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleepImpl: vi.fn().mockResolvedValue(undefined),
    });

    expect(result.aiStatus).toBe('OK');
    expect(result.modelUsed).toBe(`${DEFAULT_GEMINI_PRIMARY_MODEL} -> ${DEFAULT_GEMINI_FALLBACK_MODEL}`);
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain(DEFAULT_GEMINI_FALLBACK_MODEL);
    expect(result.limitations.some((l) => l.includes('switched to fallback model'))).toBe(true);
  });

  it('redacts API key from errors and falls back to DETERMINISTIC for structured events and KEYWORD_ONLY for filings', async () => {
    const target = makeTarget();
    const structuredBonus = makeCandidate({
      fingerprint: 'corp:inv-1:BONUS:2026-12-15:0.1000',
      typeHint: 'BONUS',
      isStructured: true,
      splitFactorHint: null,
      bonusRatioHint: 0.1,
      bonusUnitCostHint: null,
      title: 'BONIFICAÇÃO — ITUB3 (10,00)',
    });
    const unstructuredVoting = makeCandidate({
      fingerprint: 'corp:inv-1:cvm_ipe:prot-1',
      sourceKey: 'cvm_ipe',
      sourceName: 'CVM Dados Abertos (IPE)',
      typeHint: 'VOTING',
      isStructured: false,
      category: 'Assembleia',
      splitFactorHint: null,
      title: 'Convocação de AGE',
      rawDetails: 'Assembleia Geral Extraordinária',
    });

    const apiKey = 'SUPER_SECRET_GEMINI_KEY_999';
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(`Upstream error for ${apiKey}`, { status: 403 }));

    const result = await analyzeCorporateEventsWithGemini(
      [structuredBonus, unstructuredVoting],
      new Map([['inv-1', target]]),
      {
        apiKey,
        interBatchDelayMs: 0,
        fetchImpl: fetchMock as unknown as typeof fetch,
        sleepImpl: vi.fn().mockResolvedValue(undefined),
      },
    );

    expect(result.aiStatus).toBe('FAILED');
    expect(result.aiErrorMessage).not.toContain(apiKey);
    expect(result.aiErrorMessage).toContain('[redacted]');
    expect(result.events).toHaveLength(2);

    const bonusEvt = result.events.find((e) => e.type === 'BONUS');
    expect(bonusEvt?.aiConfidence).toBe('DETERMINISTIC');
    expect(bonusEvt?.suggestedAction.bonusQuantity).toBe(10);
    expect(bonusEvt?.suggestedAction.bonusUnitCost).toBeNull();
    expect(bonusEvt?.suggestedAction.targetFactor).toBe(1.1);

    const votingEvt = result.events.find((e) => e.type === 'VOTING');
    expect(votingEvt?.aiConfidence).toBe('KEYWORD_ONLY');
    expect(votingEvt?.isImportant).toBe(false);
    expect(votingEvt?.suggestedAction.applyOrder).toBe(false);
  });

  it('instructs Gemini to analyze voting/change importance and separates material mergers from routine votings', async () => {
    const instruction = buildCorporateEventSystemInstruction('2026-12-24');
    expect(instruction).toContain('importanceReason');
    expect(instruction).toContain('fusão');
    expect(instruction).toContain('incorporação');
    expect(instruction).toContain('Marque isImportant=false para votações rotineiras ou de baixa importância');

    const target = makeTarget();
    const routineAgo = makeCandidate({
      fingerprint: 'corp:inv-1:cvm_ipe:ago-routine',
      sourceKey: 'cvm_ipe',
      sourceName: 'CVM Dados Abertos (IPE)',
      typeHint: 'VOTING',
      isStructured: false,
      category: 'Assembleia',
      splitFactorHint: null,
      title: 'Assembleia — AGO — Aprovação de contas e eleição do conselho',
      rawDetails: 'Categoria: Assembleia | Tipo: AGO | Assunto: Aprovação de contas e remuneração global',
    });
    const mergerAge = makeCandidate({
      fingerprint: 'corp:inv-1:cvm_ipe:age-merger',
      sourceKey: 'cvm_ipe',
      sourceName: 'CVM Dados Abertos (IPE)',
      typeHint: 'INCORPORATION',
      isStructured: false,
      category: 'Assembleia',
      splitFactorHint: null,
      title: 'Assembleia — AGE — Aprovação de fusão e incorporação de ações',
      rawDetails: 'Categoria: Assembleia | Tipo: AGE | Assunto: Fusão e incorporação societária',
    });

    const fetchMock = vi.fn().mockResolvedValueOnce(
      makeGeminiOkResponse([
        {
          fingerprint: routineAgo.fingerprint,
          importanceReason: 'AGO rotineira apenas para aprovação de contas e remuneração.',
          isImportant: false,
          type: 'VOTING',
          confidence: 'HIGH',
          title: 'AGO rotineira de ITUB3',
          summary: 'Aprovação de contas anuais e eleição do conselho.',
          eventDate: '2026-12-15',
        },
        {
          fingerprint: mergerAge.fingerprint,
          importanceReason: 'AGE delibera sobre fusão e incorporação societária com impacto estrutural.',
          isImportant: true,
          type: 'INCORPORATION',
          confidence: 'HIGH',
          title: 'AGE de fusão e incorporação — ITUB3',
          summary: 'Votação de fusão e incorporação societária.',
          eventDate: '2026-12-15',
        },
      ]),
    );

    const result = await analyzeCorporateEventsWithGemini(
      [routineAgo, mergerAge],
      new Map([['inv-1', target]]),
      {
        apiKey: 'secret-key-123',
        interBatchDelayMs: 0,
        fetchImpl: fetchMock as unknown as typeof fetch,
        sleepImpl: vi.fn().mockResolvedValue(undefined),
      },
    );

    expect(result.aiStatus).toBe('OK');
    expect(result.events).toHaveLength(2);
    expect(result.events.find((e) => e.fingerprint === routineAgo.fingerprint)?.isImportant).toBe(false);
    const mergerEvent = result.events.find((e) => e.fingerprint === mergerAge.fingerprint);
    expect(mergerEvent?.isImportant).toBe(true);
    expect(mergerEvent?.suggestedAction.importanceReason).toBe(
      'AGE delibera sobre fusão e incorporação societária com impacto estrutural.',
    );
  });

  it('in KEYWORD_ONLY fallback (no API key), keeps merger/incorporation votes important and filters out routine AGO votes', async () => {
    const target = makeTarget();
    const routineAgo = makeCandidate({
      fingerprint: 'corp:inv-1:cvm_ipe:ago-routine',
      sourceKey: 'cvm_ipe',
      sourceName: 'CVM Dados Abertos (IPE)',
      typeHint: 'VOTING',
      isStructured: false,
      category: 'Assembleia',
      splitFactorHint: null,
      title: 'Assembleia — AGO — Aprovação das demonstrações financeiras',
      rawDetails: 'Aprovação de contas e eleição do conselho fiscal',
    });
    const mergerAge = makeCandidate({
      fingerprint: 'corp:inv-1:cvm_ipe:age-merger',
      sourceKey: 'cvm_ipe',
      sourceName: 'CVM Dados Abertos (IPE)',
      typeHint: 'VOTING',
      isStructured: false,
      category: 'Assembleia',
      splitFactorHint: null,
      title: 'Assembleia — AGE — Deliberação sobre fusão e incorporação',
      rawDetails: 'Assunto: Fusão societária',
    });

    const result = await analyzeCorporateEventsWithGemini(
      [routineAgo, mergerAge],
      new Map([['inv-1', target]]),
      { apiKey: '' },
    );

    expect(result.aiStatus).toBe('SKIPPED');
    expect(result.events.find((e) => e.fingerprint === routineAgo.fingerprint)?.isImportant).toBe(false);
    expect(result.events.find((e) => e.fingerprint === mergerAge.fingerprint)?.isImportant).toBe(true);
  });

  it('keeps same-ticker candidates together in batches and validates mergeIntoEventId per ticker', async () => {
    const sanbTarget = makeTarget({ id: 'inv-sanb', ticker: 'SANB11' });
    const otherTarget = makeTarget({ id: 'inv-other', ticker: 'PETR4' });

    const candidates = [
      makeCandidate({
        fingerprint: 'fp-sanb-1',
        investmentId: 'inv-sanb',
        ticker: 'SANB11',
        isStructured: false,
        typeHint: 'MATERIAL_FACT',
        title: 'Fato Relevante — Lançamento da Oferta Pública',
      }),
      makeCandidate({
        fingerprint: 'fp-other-1',
        investmentId: 'inv-other',
        ticker: 'PETR4',
        isStructured: false,
        typeHint: 'MATERIAL_FACT',
        title: 'Fato Relevante — Outro',
      }),
      makeCandidate({
        fingerprint: 'fp-sanb-2',
        investmentId: 'inv-sanb',
        ticker: 'SANB11',
        isStructured: false,
        typeHint: 'MATERIAL_FACT',
        title: 'Fato Relevante — Precificação da Oferta Pública',
      }),
    ];

    const batches = buildTickerAwareBatches(candidates, 2);
    expect(batches).toHaveLength(2);
    expect(batches[0]?.map((c) => c.fingerprint)).toEqual(['fp-sanb-1', 'fp-sanb-2']);
    expect(batches[1]?.map((c) => c.fingerprint)).toEqual(['fp-other-1']);

    const existingPending: ExistingPendingCorporateEventContext = {
      id: 'evt-sanb-existing',
      investmentId: 'inv-sanb',
      ticker: 'SANB11',
      fingerprint: 'fp-sanb-0',
      themeKey: 'oferta-publica-acoes',
      sourceFingerprints: ['fp-sanb-0'],
      type: 'MATERIAL_FACT',
      title: 'Fato Relevante — Oferta Pública de Ações',
      summary: 'Lançamento inicial.',
      eventDate: '2026-12-23',
      announcedAt: null,
      sourceName: 'CVM Dados Abertos (IPE)',
      sourceUrl: null,
      aiConfidence: 'HIGH',
      updates: [],
      suggestedAction: null,
      notifiedAt: '2026-12-23T12:30:00.000Z',
    };

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        makeGeminiOkResponse([
          {
            fingerprint: 'fp-sanb-1',
            importanceReason: 'Atualização da oferta pública: alteração de cronograma',
            isImportant: true,
            type: 'MATERIAL_FACT',
            confidence: 'HIGH',
            title: 'Oferta Pública de Ações',
            summary: 'Cronograma atualizado.',
            eventDate: '2026-12-24',
            themeKey: 'Oferta Pública de Ações',
            mergeIntoEventId: 'evt-sanb-existing',
            updateSummary: 'Cronograma da oferta pública alterado.',
            hasNewUpdate: true,
          },
        ]),
      )
      .mockResolvedValueOnce(
        makeGeminiOkResponse([
          {
            fingerprint: 'fp-other-1',
            importanceReason: 'Evento de PETR4',
            isImportant: true,
            type: 'MATERIAL_FACT',
            confidence: 'HIGH',
            title: 'Fato Relevante PETR4',
            summary: 'Resumo PETR4',
            eventDate: '2026-12-24',
            themeKey: 'outro-evento-petr4',
            // Cross-ticker ID hallucination must be stripped!
            mergeIntoEventId: 'evt-sanb-existing',
            updateSummary: 'Atualização PETR4',
            hasNewUpdate: true,
          },
        ]),
      );

    const result = await analyzeCorporateEventsWithGemini(
      [candidates[0]!, candidates[1]!],
      new Map([
        ['inv-sanb', sanbTarget],
        ['inv-other', otherTarget],
      ]),
      {
        apiKey: 'secret-key-123',
        batchSize: 1,
        interBatchDelayMs: 0,
        existingPendingEventsByInvestment: new Map([['inv-sanb', [existingPending]]]),
        fetchImpl: fetchMock as unknown as typeof fetch,
        sleepImpl: vi.fn().mockResolvedValue(undefined),
      },
    );

    const sanbAnalyzed = result.events.find((e) => e.fingerprint === 'fp-sanb-1');
    expect(sanbAnalyzed?.mergeIntoEventId).toBe('evt-sanb-existing');
    expect(sanbAnalyzed?.themeKey).toBe('oferta-publica-acoes');
    expect(sanbAnalyzed?.updateSummary).toBe('Cronograma da oferta pública alterado.');

    const otherAnalyzed = result.events.find((e) => e.fingerprint === 'fp-other-1');
    expect(otherAnalyzed?.mergeIntoEventId).toBeNull();
  });

  it('consolidates legacy pending events via deterministic fallback when API key is missing', async () => {
    const legacyGroup: ExistingPendingCorporateEventContext[] = [
      {
        id: 'evt-1',
        investmentId: 'inv-sanb',
        ticker: 'SANB11',
        fingerprint: 'fp-1',
        themeKey: null,
        sourceFingerprints: ['fp-1'],
        type: 'MATERIAL_FACT',
        title: 'Fato Relevante — Lançamento da Oferta Pública de Ações',
        summary: 'Lançamento da oferta.',
        eventDate: '2026-12-23',
        announcedAt: null,
        sourceName: 'CVM Dados Abertos (IPE)',
        sourceUrl: 'https://example.com/1',
        aiConfidence: 'HIGH',
        updates: [],
        suggestedAction: null,
        notifiedAt: '2026-12-23T12:30:00.000Z',
      },
      {
        id: 'evt-2',
        investmentId: 'inv-sanb',
        ticker: 'SANB11',
        fingerprint: 'fp-2',
        themeKey: null,
        sourceFingerprints: ['fp-2'],
        type: 'MATERIAL_FACT',
        title: 'Fato Relevante — Precificação da Oferta Pública de Ações',
        summary: 'Precificação definida.',
        eventDate: '2026-12-26',
        announcedAt: null,
        sourceName: 'CVM Dados Abertos (IPE)',
        sourceUrl: 'https://example.com/2',
        aiConfidence: 'HIGH',
        updates: [],
        suggestedAction: null,
        notifiedAt: '2026-12-26T12:30:00.000Z',
      },
    ];

    const grouped = await consolidatePendingEventsWithGemini([legacyGroup], { apiKey: '' });
    expect(grouped.decisions).toHaveLength(2);
    expect(grouped.decisions[0]?.themeKey).toBe('oferta-publica-acoes');
    expect(grouped.decisions[1]?.themeKey).toBe('oferta-publica-acoes');
  });

  it('forwards documentExcerpt to Gemini and instructs detailed impact-oriented summaries', async () => {
    const instruction = buildCorporateEventSystemInstruction('2026-12-28');
    expect(instruction).toContain('documentExcerpt');
    expect(instruction).toContain('O que pode mudar e impactos');
    expect(instruction).toContain('subsidiária integral');

    const target = makeTarget({ id: 'inv-eztc', ticker: 'EZTC3' });
    const candidate = makeCandidate({
      fingerprint: 'corp:inv-eztc:cvm_ipe:age-1',
      investmentId: 'inv-eztc',
      ticker: 'EZTC3',
      sourceKey: 'cvm_ipe',
      sourceName: 'CVM Dados Abertos (IPE)',
      sourceUrl: 'https://www.rad.cvm.gov.br/ENET/frmDownloadDocumento.aspx?numSequencia=555',
      typeHint: 'INCORPORATION',
      isStructured: false,
      category: 'Assembleia',
      title: 'Assembleia — AGE — Reorganização Societária',
      rawDetails: 'Companhia: EZTEC | Assunto: Aprovação de Laudo de Avaliação',
      documentExcerpt:
        'Ata da AGE: incorporação da subsidiária integral SPE Projeto Alfa (patrimônio líquido de R$ 42,5 milhões), sem emissão de novas ações, sem diluição e sem direito de recesso.',
      splitFactorHint: null,
    });

    const fetchMock = vi.fn().mockResolvedValueOnce(
      makeGeminiOkResponse([
        {
          fingerprint: candidate.fingerprint,
          importanceReason: 'Incorporação de subsidiária integral SPE Projeto Alfa (sem diluição)',
          isImportant: true,
          type: 'INCORPORATION',
          confidence: 'HIGH',
          title: 'Incorporação da subsidiária integral SPE Projeto Alfa',
          summary:
            'O que aconteceu: A AGE aprovou o laudo de avaliação (R$ 42,5 milhões) e a incorporação da subsidiária integral SPE Projeto Alfa.\nO que pode mudar e impactos: Como se trata de subsidiária integral, não há emissão de novas ações, diluição, troca de ticker ou direito de recesso.\nO que fazer: Apenas acompanhamento; nenhum ajuste na carteira é necessário.',
          eventDate: '2026-12-14',
          themeKey: 'incorporacao-spe-projeto-alfa',
          suggestedAction: {
            applyOrder: false,
            orderType: null,
            adjustTargets: false,
            renameTicker: false,
            suggestedComment:
              '[2026-12-14] Incorporação da subsidiária integral SPE Projeto Alfa (R$ 42,5 milhões) sem emissão de novas ações ou diluição para EZTC3.',
          },
        },
      ]),
    );

    const result = await analyzeCorporateEventsWithGemini(
      [candidate],
      new Map([['inv-eztc', target]]),
      {
        apiKey: 'secret-key-123',
        interBatchDelayMs: 0,
        fetchImpl: fetchMock as unknown as typeof fetch,
        sleepImpl: vi.fn().mockResolvedValue(undefined),
      },
    );

    const requestBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as {
      contents: Array<{ parts: Array<{ text: string }> }>;
    };
    const userPayload = JSON.parse(requestBody.contents[0]?.parts[0]?.text ?? '{}') as {
      events: Array<{ documentExcerpt?: string | null }>;
    };
    expect(userPayload.events[0]?.documentExcerpt).toContain('SPE Projeto Alfa');
    expect(result.events[0]?.summary).toContain('não há emissão de novas ações');

    // Also verify fallback includes documentExcerpt snippet when Gemini is unavailable
    const fallbackResult = await analyzeCorporateEventsWithGemini(
      [candidate],
      new Map([['inv-eztc', target]]),
      { apiKey: '' },
    );
    expect(fallbackResult.events[0]?.summary).toContain('SPE Projeto Alfa');
    expect(fallbackResult.events[0]?.summary).toContain('Verifique no link da fonte');
  });

  it('populates actionSeverity and actionSummary with HIGH floor for mutations and MEDIUM cap for already-applied orders', async () => {
    const instruction = buildCorporateEventSystemInstruction('2026-12-30');
    expect(instruction).toContain('actionSeverity');
    expect(instruction).toContain('actionSummary');

    const targetWithExistingSplit = makeTarget({
      existingOrders: [
        { id: 'ord-split', type: 'SPLIT', quantity: 2, price: 0, orderDate: '2026-12-14' },
      ],
    });
    const splitCandidate = makeCandidate();
    const infoCandidate = makeCandidate({
      fingerprint: 'corp:inv-1:cvm_ipe:concession',
      sourceKey: 'cvm_ipe',
      sourceName: 'CVM Dados Abertos (IPE)',
      typeHint: 'MATERIAL_FACT',
      isStructured: false,
      category: 'Fato Relevante',
      splitFactorHint: null,
      title: 'Fato Relevante — Prorrogação de concessões por 30 anos',
      rawDetails: 'Renovação de concessões sem alteração no capital social ou ticker.',
    });
    const riskCandidate = makeCandidate({
      fingerprint: 'corp:inv-1:cvm_ipe:rj',
      sourceKey: 'cvm_ipe',
      sourceName: 'CVM Dados Abertos (IPE)',
      typeHint: 'MATERIAL_FACT',
      isStructured: false,
      category: 'Fato Relevante',
      splitFactorHint: null,
      title: 'Fato Relevante — Pedido de Recuperação Judicial',
      rawDetails: 'Companhia ajuizou pedido de recuperação judicial.',
    });

    const fetchMock = vi.fn().mockResolvedValueOnce(
      makeGeminiOkResponse([
        {
          fingerprint: splitCandidate.fingerprint,
          importanceReason: 'Desdobramento 2:1',
          isImportant: true,
          actionSeverity: 'HIGH',
          actionSummary: 'Ação necessária: aprove a ordem de SPLIT 2:1.',
          type: 'SPLIT',
          confidence: 'HIGH',
          title: 'Desdobramento 2:1',
          summary: 'Split 2:1.',
          eventDate: '2026-12-15',
          suggestedAction: {
            applyOrder: true,
            orderType: 'SPLIT',
            splitFactor: 2,
            adjustTargets: true,
            targetFactor: 2,
          },
        },
        {
          fingerprint: infoCandidate.fingerprint,
          importanceReason: 'Prorrogação de concessões por 30 anos',
          isImportant: true,
          actionSeverity: 'LOW',
          actionSummary: 'Nenhuma ação necessária — evento positivo de longo prazo.',
          type: 'MATERIAL_FACT',
          confidence: 'HIGH',
          title: 'Prorrogação das concessões por 30 anos',
          summary: 'Continuidade operacional garantida sem diluição.',
          eventDate: '2026-12-21',
          suggestedAction: { applyOrder: false, adjustTargets: false, renameTicker: false },
        },
        {
          fingerprint: riskCandidate.fingerprint,
          importanceReason: 'Pedido de recuperação judicial',
          isImportant: true,
          actionSeverity: 'HIGH',
          actionSummary: 'Atenção grave: recuperação judicial — reavalie a posição.',
          type: 'MATERIAL_FACT',
          confidence: 'HIGH',
          title: 'Pedido de Recuperação Judicial',
          summary: 'Companhia entrou em recuperação judicial.',
          eventDate: '2026-12-22',
          suggestedAction: { applyOrder: false, adjustTargets: false, renameTicker: false },
        },
      ]),
    );

    const result = await analyzeCorporateEventsWithGemini(
      [splitCandidate, infoCandidate, riskCandidate],
      new Map([['inv-1', targetWithExistingSplit]]),
      {
        apiKey: 'secret-key-123',
        interBatchDelayMs: 0,
        fetchImpl: fetchMock as unknown as typeof fetch,
        sleepImpl: vi.fn().mockResolvedValue(undefined),
      },
    );

    const splitEvt = result.events.find((e) => e.fingerprint === splitCandidate.fingerprint);
    // Because an identical SPLIT order already exists within ±5 days, applyOrder & adjustTargets are unchecked
    // and severity is capped at MEDIUM with a duplicate-order guidance message.
    expect(splitEvt?.suggestedAction.applyOrder).toBe(false);
    expect(splitEvt?.suggestedAction.actionSeverity).toBe('MEDIUM');
    expect(splitEvt?.suggestedAction.actionSummary).toContain('±5 dias');

    const infoEvt = result.events.find((e) => e.fingerprint === infoCandidate.fingerprint);
    expect(infoEvt?.suggestedAction.actionSeverity).toBe('LOW');
    expect(infoEvt?.suggestedAction.actionSummary).toContain('Nenhuma ação necessária');

    const riskEvt = result.events.find((e) => e.fingerprint === riskCandidate.fingerprint);
    expect(riskEvt?.suggestedAction.actionSeverity).toBe('HIGH');
    expect(riskEvt?.suggestedAction.actionSummary).toContain('recuperação judicial');

    // Verify deterministic fallback sets HIGH for structured BONUS with active position
    const bonusTarget = makeTarget();
    const bonusCandidate = makeCandidate({
      fingerprint: 'corp:inv-1:BONUS:2026-12-20:0.1000',
      typeHint: 'BONUS',
      isStructured: true,
      splitFactorHint: null,
      bonusRatioHint: 0.1,
      bonusUnitCostHint: null,
      title: 'Bonificação 10%',
    });
    const fallbackRes = await analyzeCorporateEventsWithGemini(
      [bonusCandidate],
      new Map([['inv-1', bonusTarget]]),
      { apiKey: '' },
    );
    expect(fallbackRes.events[0]?.suggestedAction.applyOrder).toBe(true);
    expect(fallbackRes.events[0]?.suggestedAction.actionSeverity).toBe('HIGH');
    expect(fallbackRes.events[0]?.suggestedAction.actionSummary).toContain('custo atribuído IRPF');
  });

  it('tolerates null or empty-string actionSeverity/actionSummary in Gemini responses without failing the batch', async () => {
    const target = makeTarget();
    const routineCandidate = makeCandidate({
      fingerprint: 'corp:inv-1:cvm_ipe:routine-nulls',
      sourceKey: 'cvm_ipe',
      sourceName: 'CVM Dados Abertos (IPE)',
      typeHint: 'VOTING',
      isStructured: false,
      category: 'Assembleia',
      splitFactorHint: null,
      title: 'AGO — Aprovação de contas',
      rawDetails: 'AGO anual rotineira.',
    });
    const fetchMock = vi.fn().mockResolvedValueOnce(
      makeGeminiOkResponse([
        {
          fingerprint: routineCandidate.fingerprint,
          importanceReason: 'AGO rotineira',
          isImportant: false,
          actionSeverity: null,
          actionSummary: null,
          type: 'VOTING',
          confidence: 'HIGH',
          title: 'AGO rotineira',
          summary: 'Aprovação anual de contas.',
          eventDate: '2026-12-20',
        },
      ]),
    );

    const result = await analyzeCorporateEventsWithGemini(
      [routineCandidate],
      new Map([['inv-1', target]]),
      {
        apiKey: 'secret-key-123',
        interBatchDelayMs: 0,
        fetchImpl: fetchMock as unknown as typeof fetch,
        sleepImpl: vi.fn().mockResolvedValue(undefined),
      },
    );

    expect(result.aiStatus).toBe('OK');
    expect(result.events[0]?.isImportant).toBe(false);

    // Also verify consolidatePendingEventsWithGemini tolerates "" and null on non-latest items
    const pendingGroup: ExistingPendingCorporateEventContext[] = [
      {
        id: 'evt-1',
        investmentId: 'inv-1',
        ticker: 'ITUB3',
        fingerprint: 'fp-1',
        themeKey: null,
        sourceFingerprints: ['fp-1'],
        type: 'MATERIAL_FACT',
        title: 'Lançamento',
        summary: 'Lançamento da oferta.',
        eventDate: '2026-12-20',
        announcedAt: null,
        sourceName: 'CVM',
        sourceUrl: null,
        aiConfidence: 'HIGH',
        updates: [],
        suggestedAction: null,
        notifiedAt: null,
      },
      {
        id: 'evt-2',
        investmentId: 'inv-1',
        ticker: 'ITUB3',
        fingerprint: 'fp-2',
        themeKey: null,
        sourceFingerprints: ['fp-2'],
        type: 'MATERIAL_FACT',
        title: 'Precificação',
        summary: 'Precificação definida.',
        eventDate: '2026-12-22',
        announcedAt: null,
        sourceName: 'CVM',
        sourceUrl: null,
        aiConfidence: 'HIGH',
        updates: [],
        suggestedAction: null,
        notifiedAt: null,
      },
    ];
    const groupFetchMock = vi.fn().mockResolvedValueOnce(
      makeGeminiOkResponse([
        {
          eventId: 'evt-1',
          themeKey: 'oferta-publica',
          updateSummary: 'Lançamento',
          hasNewUpdate: true,
          actionSeverity: '',
          actionSummary: null,
        },
        {
          eventId: 'evt-2',
          themeKey: 'oferta-publica',
          updateSummary: 'Precificação',
          hasNewUpdate: true,
          consolidatedTitle: 'Oferta Pública',
          consolidatedSummary: 'Precificação definida.',
          importanceReason: 'Precificação da oferta',
          actionSeverity: 'MEDIUM',
          actionSummary: 'Atenção: verifique o preço da oferta.',
        },
      ]),
    );
    const grouped = await consolidatePendingEventsWithGemini([pendingGroup], {
      apiKey: 'secret-key-123',
      interBatchDelayMs: 0,
      fetchImpl: groupFetchMock as unknown as typeof fetch,
      sleepImpl: vi.fn().mockResolvedValue(undefined),
    });
    expect(grouped.limitations).toHaveLength(0);
    expect(grouped.decisions.find((d) => d.eventId === 'evt-1')?.actionSeverity).toBeNull();
    expect(grouped.decisions.find((d) => d.eventId === 'evt-2')?.actionSeverity).toBe('MEDIUM');
  });

  it('accepts bare top-level JSON arrays and coerces null/zero/overlong LLM fields without failing the batch', async () => {
    const target = makeTarget();
    const candidate = makeCandidate({
      fingerprint: 'corp:inv-1:cvm_ipe:bare-array-1',
      sourceKey: 'cvm_ipe',
      sourceName: 'CVM Dados Abertos (IPE)',
      typeHint: null,
      isStructured: false,
      splitFactorHint: null,
      title: 'Assembleia — AGE — Capitalização de reservas sem bonificação de ações',
      rawDetails: 'Capitalização sem emissão de novas ações.',
    });

    // Gemini returns a bare array [...] instead of {"events": [...]} with null/0/overlong fields
    const bareArrayResponse = new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify([
                    {
                      fingerprint: candidate.fingerprint,
                      importanceReason: null,
                      isImportant: true,
                      actionSeverity: 'low',
                      actionSummary: null,
                      type: 'VOTING',
                      confidence: 'high',
                      title: 'AGE: Capitalização de reservas sem bonificação',
                      summary: 'S'.repeat(2400),
                      eventDate: '2026-12-16',
                      themeKey: 'capitalizacao-reservas',
                      mergeIntoEventId: null,
                      updateSummary: null,
                      hasNewUpdate: null,
                      suggestedAction: {
                        applyOrder: null,
                        orderType: 'NONE',
                        splitFactor: '1:10',
                        bonusRatio: '10%',
                        bonusQuantity: 0,
                        bonusUnitCost: 0,
                        adjustTargets: null,
                        targetFactor: '0',
                        renameTicker: null,
                        newTicker: null,
                        suggestedComment: null,
                      },
                    },
                  ]),
                },
              ],
            },
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );

    const fetchMock = vi.fn().mockResolvedValueOnce(bareArrayResponse);
    const result = await analyzeCorporateEventsWithGemini(
      [candidate],
      new Map([['inv-1', target]]),
      {
        apiKey: 'secret-key-123',
        interBatchDelayMs: 0,
        fetchImpl: fetchMock as unknown as typeof fetch,
        sleepImpl: vi.fn().mockResolvedValue(undefined),
      },
    );

    expect(result.aiStatus).toBe('OK');
    expect(result.events).toHaveLength(1);
    expect(result.events[0]?.aiConfidence).toBe('HIGH');
    expect(result.events[0]?.type).toBe('VOTING');
    expect(result.events[0]?.summary.length).toBe(2000);
    expect(result.events[0]?.suggestedAction.actionSeverity).toBe('LOW');
    expect(result.events[0]?.suggestedAction.applyOrder).toBe(false);
    expect(result.events[0]?.suggestedAction.orderType).toBeNull();
    expect(result.events[0]?.suggestedAction.splitFactor).toBeNull();
    expect(result.events[0]?.suggestedAction.bonusRatio).toBeNull();
  });

  it('retries malformed JSON once and falls back per-batch to fallbackModel on sustained 503 without abandoning primary for later batches', async () => {
    const target1 = makeTarget({ id: 'inv-1', ticker: 'SAPR11' });
    const target2 = makeTarget({ id: 'inv-2', ticker: 'AZZA3' });
    const cand1 = makeCandidate({
      fingerprint: 'corp:inv-1:cvm_ipe:p1',
      investmentId: 'inv-1',
      ticker: 'SAPR11',
      isStructured: false,
      typeHint: null,
      splitFactorHint: null,
      title: 'AGE Sanepar',
    });
    const cand2 = makeCandidate({
      fingerprint: 'corp:inv-2:cvm_ipe:p2',
      investmentId: 'inv-2',
      ticker: 'AZZA3',
      isStructured: false,
      typeHint: null,
      splitFactorHint: null,
      title: 'AGE Azzas',
    });

    const urlsCalled: string[] = [];
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      urlsCalled.push(url);
      // Batch 1: primary fails 503 x3 (initial + 2 backoff retries), then fallback succeeds
      if (urlsCalled.length <= 3) {
        return new Response('Service Unavailable', { status: 503 });
      }
      if (urlsCalled.length === 4) {
        return makeGeminiOkResponse([
          {
            fingerprint: cand1.fingerprint,
            isImportant: true,
            type: 'VOTING',
            confidence: 'HIGH',
            title: 'AGE Sanepar',
            summary: 'Capitalização sem bonificação.',
            eventDate: '2026-12-16',
          },
        ]);
      }
      // Batch 2: starts back on primary model, returns broken JSON once, then succeeds on retry
      if (urlsCalled.length === 5) {
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: '{"events":[{"fingerprint":"broken' }] } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return makeGeminiOkResponse([
        {
          fingerprint: cand2.fingerprint,
          isImportant: true,
          type: 'INCORPORATION',
          confidence: 'HIGH',
          title: 'Cisão parcial Azzas',
          summary: 'Incorporação de parcela cindida.',
          eventDate: '2026-12-23',
        },
      ]);
    });

    const result = await analyzeCorporateEventsWithGemini(
      [cand1, cand2],
      new Map([
        ['inv-1', target1],
        ['inv-2', target2],
      ]),
      {
        apiKey: 'secret-key-123',
        batchSize: 1,
        interBatchDelayMs: 0,
        fetchImpl: fetchMock as unknown as typeof fetch,
        sleepImpl: vi.fn().mockResolvedValue(undefined),
      },
    );

    expect(result.aiStatus).toBe('OK');
    expect(result.modelUsed).toBe(`${DEFAULT_GEMINI_PRIMARY_MODEL} -> ${DEFAULT_GEMINI_FALLBACK_MODEL}`);
    expect(result.limitations).toHaveLength(0);
    expect(urlsCalled[0]).toContain(DEFAULT_GEMINI_PRIMARY_MODEL);
    expect(urlsCalled[3]).toContain(DEFAULT_GEMINI_FALLBACK_MODEL);
    // Batch 2 returned to primary model (503 fallback was per-batch, not permanent)
    expect(urlsCalled[4]).toContain(DEFAULT_GEMINI_PRIMARY_MODEL);
    expect(urlsCalled[5]).toContain(DEFAULT_GEMINI_PRIMARY_MODEL);
    expect(result.events).toHaveLength(2);
    expect(result.events.every((e) => e.aiConfidence === 'HIGH')).toBe(true);
  });

  it('omits a re-analyzed event fingerprint from existingPendingEvents sent to Gemini', async () => {
    const target = makeTarget();
    const retryCand = makeCandidate({
      fingerprint: 'corp:inv-1:cvm_ipe:retry-fp',
      isStructured: false,
      typeHint: null,
      splitFactorHint: null,
    });

    let sentUserPayload = '';
    const fetchMock = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        contents: Array<{ parts: Array<{ text: string }> }>;
      };
      sentUserPayload = body.contents[0]?.parts[0]?.text ?? '';
      return makeGeminiOkResponse([
        {
          fingerprint: retryCand.fingerprint,
          isImportant: true,
          type: 'VOTING',
          confidence: 'HIGH',
          title: 'AGE Reanalisada',
          summary: 'Análise completa.',
          eventDate: '2026-12-16',
        },
      ]);
    });

    const existingPending = new Map<string, ExistingPendingCorporateEventContext[]>([
      [
        'inv-1',
        [
          {
            id: 'evt-self',
            investmentId: 'inv-1',
            ticker: 'ITUB3',
            fingerprint: retryCand.fingerprint,
            themeKey: 'bonificacao',
            sourceFingerprints: [retryCand.fingerprint],
            type: 'BONUS',
            title: 'Old keyword fallback title',
            summary: 'Classificado apenas por palavras-chave',
            eventDate: '2026-12-16',
            announcedAt: null,
            sourceName: 'CVM Dados Abertos (IPE)',
            sourceUrl: null,
            aiConfidence: 'KEYWORD_ONLY',
            updates: [],
            suggestedAction: null,
            notifiedAt: '2026-12-29T15:34:37.132Z',
          },
          {
            id: 'evt-other',
            investmentId: 'inv-1',
            ticker: 'ITUB3',
            fingerprint: 'corp:inv-1:cvm_ipe:other-fp',
            themeKey: 'oferta-publica',
            sourceFingerprints: ['corp:inv-1:cvm_ipe:other-fp'],
            type: 'MATERIAL_FACT',
            title: 'Other pending event',
            summary: 'Another theme.',
            eventDate: '2026-12-20',
            announcedAt: null,
            sourceName: 'CVM Dados Abertos (IPE)',
            sourceUrl: null,
            aiConfidence: 'HIGH',
            updates: [],
            suggestedAction: null,
            notifiedAt: null,
          },
        ],
      ],
    ]);

    await analyzeCorporateEventsWithGemini([retryCand], new Map([['inv-1', target]]), {
      apiKey: 'secret-key-123',
      interBatchDelayMs: 0,
      existingPendingEventsByInvestment: existingPending,
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleepImpl: vi.fn().mockResolvedValue(undefined),
    });

    const parsedPayload = JSON.parse(sentUserPayload) as {
      existingPendingEvents?: Array<{ eventId: string }>;
    };
    expect(parsedPayload.existingPendingEvents?.map((e) => e.eventId)).toEqual(['evt-other']);
  });

  it('does not abort remaining batches on primaryModel when a per-batch 503 fallback hits PerDay 429 on fallbackModel', async () => {
    const target1 = makeTarget({ id: 'inv-1', ticker: 'SAPR11' });
    const target2 = makeTarget({ id: 'inv-2', ticker: 'AZZA3' });
    const cand1 = makeCandidate({
      fingerprint: 'corp:inv-1:cvm_ipe:b1',
      investmentId: 'inv-1',
      ticker: 'SAPR11',
      isStructured: false,
      typeHint: null,
      splitFactorHint: null,
      title: 'AGE Batch 1',
    });
    const cand2 = makeCandidate({
      fingerprint: 'corp:inv-2:cvm_ipe:b2',
      investmentId: 'inv-2',
      ticker: 'AZZA3',
      isStructured: false,
      typeHint: null,
      splitFactorHint: null,
      title: 'AGE Batch 2',
    });

    const urlsCalled: string[] = [];
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      urlsCalled.push(url);
      // Batch 1: primary 503 x3 -> falls back to 3.1 which returns PerDay 429
      if (urlsCalled.length <= 3) {
        return new Response('Service Unavailable', { status: 503 });
      }
      if (urlsCalled.length === 4) {
        return new Response(
          JSON.stringify({
            error: {
              message: 'Daily quota reached',
              details: [
                {
                  '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
                  violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel' }],
                },
              ],
            },
          }),
          { status: 429 },
        );
      }
      // Batch 2: still runs on primaryModel and succeeds
      return makeGeminiOkResponse([
        {
          fingerprint: cand2.fingerprint,
          isImportant: true,
          type: 'VOTING',
          confidence: 'HIGH',
          title: 'AGE Batch 2',
          summary: 'Analisado com sucesso no modelo primário.',
          eventDate: '2026-12-23',
        },
      ]);
    });

    const result = await analyzeCorporateEventsWithGemini(
      [cand1, cand2],
      new Map([
        ['inv-1', target1],
        ['inv-2', target2],
      ]),
      {
        apiKey: 'secret-key-123',
        batchSize: 1,
        interBatchDelayMs: 0,
        fetchImpl: fetchMock as unknown as typeof fetch,
        sleepImpl: vi.fn().mockResolvedValue(undefined),
      },
    );

    expect(result.aiStatus).toBe('PARTIAL');
    expect(urlsCalled).toHaveLength(5);
    expect(urlsCalled[3]).toContain(DEFAULT_GEMINI_FALLBACK_MODEL);
    expect(urlsCalled[4]).toContain(DEFAULT_GEMINI_PRIMARY_MODEL);
    expect(result.events.find((e) => e.fingerprint === cand2.fingerprint)?.aiConfidence).toBe('HIGH');
  });

  it('populates stockChangeLikelihood and stockChangeSummary from Gemini and enforces deterministic invariants for mutations and fallback items', async () => {
    const instruction = buildCorporateEventSystemInstruction('2027-01-02');
    expect(instruction).toContain('stockChangeLikelihood');
    expect(instruction).toContain('stockChangeSummary');

    const target = makeTarget({ id: 'inv-slce', ticker: 'SLCE3' });
    const votingCand = makeCandidate({
      fingerprint: 'corp:inv-slce:cvm_ipe:age-inc',
      investmentId: 'inv-slce',
      ticker: 'SLCE3',
      sourceKey: 'cvm_ipe',
      sourceName: 'CVM Dados Abertos (IPE)',
      typeHint: 'VOTING',
      isStructured: false,
      splitFactorHint: null,
      title: 'Assembleia — AGE — Proposta da Administração para Incorporação em 04/01/2027',
      rawDetails: 'Incorporação de subsidiária integral sem emissão de novas ações.',
    });
    const splitCand = makeCandidate({
      fingerprint: 'corp:inv-slce:SPLIT:2027-01-10:2.0000',
      investmentId: 'inv-slce',
      ticker: 'SLCE3',
      typeHint: 'SPLIT',
      isStructured: true,
      splitFactorHint: 2,
      title: 'Desdobramento 2:1 — SLCE3',
    });

    const fetchMock = vi.fn().mockResolvedValueOnce(
      makeGeminiOkResponse([
        {
          fingerprint: votingCand.fingerprint,
          isImportant: true,
          type: 'VOTING',
          confidence: 'HIGH',
          title: 'AGE: Incorporação de subsidiária integral',
          summary: 'Incorporação interna de subsidiária integral sem emissão de novas ações.',
          eventDate: '2027-01-04',
          actionSeverity: 'LOW',
          actionSummary: 'Monitoramento apenas.',
          stockChangeLikelihood: 'unlikely',
          stockChangeSummary:
            'Improvável: incorporação de subsidiária integral sem emissão de novas ações nem alteração de ticker.',
        },
        {
          fingerprint: splitCand.fingerprint,
          isImportant: true,
          type: 'SPLIT',
          confidence: 'HIGH',
          title: 'Desdobramento 2:1',
          summary: 'Ações dobram em quantidade.',
          eventDate: '2027-01-10',
          // Even if LLM erroneously says UNLIKELY on a SPLIT, deterministic invariant forces LIKELY
          stockChangeLikelihood: 'UNLIKELY',
          stockChangeSummary: 'Quantidade de ações será multiplicada por 2.',
          suggestedAction: {
            applyOrder: true,
            orderType: 'SPLIT',
            splitFactor: 2,
            adjustTargets: true,
            targetFactor: 2,
          },
        },
      ]),
    );

    const result = await analyzeCorporateEventsWithGemini(
      [votingCand, splitCand],
      new Map([['inv-slce', target]]),
      {
        apiKey: 'secret-key-123',
        interBatchDelayMs: 0,
        fetchImpl: fetchMock as unknown as typeof fetch,
        sleepImpl: vi.fn().mockResolvedValue(undefined),
      },
    );

    const votingEvt = result.events.find((e) => e.fingerprint === votingCand.fingerprint);
    expect(votingEvt?.suggestedAction.stockChangeLikelihood).toBe('UNLIKELY');
    expect(votingEvt?.suggestedAction.stockChangeSummary).toContain('subsidiária integral');

    const splitEvt = result.events.find((e) => e.fingerprint === splitCand.fingerprint);
    expect(splitEvt?.suggestedAction.stockChangeLikelihood).toBe('LIKELY');
    expect(splitEvt?.suggestedAction.stockChangeSummary).toContain('multiplicada por 2');

    // KEYWORD_ONLY fallback without API key infers POSSIBLE for generic incorporation AGE,
    // POSSIBLE for subscriptions even when ticker does not change, and UNLIKELY for sem bonificação
    const fallbackResult = await analyzeCorporateEventsWithGemini(
      [
        makeCandidate({
          fingerprint: 'corp:inv-slce:cvm_ipe:age-generic',
          investmentId: 'inv-slce',
          ticker: 'SLCE3',
          sourceKey: 'cvm_ipe',
          sourceName: 'CVM Dados Abertos (IPE)',
          typeHint: 'VOTING',
          isStructured: false,
          splitFactorHint: null,
          title: 'Assembleia — AGE — Proposta da Administração para Incorporação em 04/01/2027',
          rawDetails: 'Proposta para AGE de incorporação societária.',
        }),
        makeCandidate({
          fingerprint: 'corp:inv-slce:cvm_ipe:sub-same-ticker',
          investmentId: 'inv-slce',
          ticker: 'SLCE3',
          sourceKey: 'cvm_ipe',
          sourceName: 'CVM Dados Abertos (IPE)',
          typeHint: 'SUBSCRIPTION',
          isStructured: false,
          splitFactorHint: null,
          title: 'Subscrição de novas ações sem alteração de ticker',
          rawDetails: 'Aumento de capital com direito de preferência sem alteração de ticker.',
        }),
        makeCandidate({
          fingerprint: 'corp:inv-slce:cvm_ipe:cap-no-bonus',
          investmentId: 'inv-slce',
          ticker: 'SLCE3',
          sourceKey: 'cvm_ipe',
          sourceName: 'CVM Dados Abertos (IPE)',
          typeHint: null,
          isStructured: false,
          category: 'Assembleia',
          splitFactorHint: null,
          title: 'Assembleia — AGE — Aumento do Capital Social sem bonificação de ações',
          rawDetails: 'Capitalização de reservas sem bonificação de ações.',
        }),
      ],
      new Map([['inv-slce', target]]),
      { apiKey: '' },
    );
    const genericInc = fallbackResult.events.find(
      (e) => e.fingerprint === 'corp:inv-slce:cvm_ipe:age-generic',
    );
    expect(genericInc?.suggestedAction.stockChangeLikelihood).toBe('POSSIBLE');
    expect(genericInc?.suggestedAction.stockChangeSummary).toContain('Mudança possível na ação');

    const subSameTicker = fallbackResult.events.find(
      (e) => e.fingerprint === 'corp:inv-slce:cvm_ipe:sub-same-ticker',
    );
    expect(subSameTicker?.suggestedAction.stockChangeLikelihood).toBe('POSSIBLE');

    const capNoBonus = fallbackResult.events.find(
      (e) => e.fingerprint === 'corp:inv-slce:cvm_ipe:cap-no-bonus',
    );
    expect(capNoBonus?.suggestedAction.stockChangeLikelihood).toBe('UNLIKELY');
  });
});
