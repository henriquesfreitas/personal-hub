import { describe, expect, it, vi } from 'vitest';
import {
  analyzeCorporateEventsWithGemini,
  buildCorporateEventSystemInstruction,
  DEFAULT_GEMINI_FALLBACK_MODEL,
  DEFAULT_GEMINI_PRIMARY_MODEL,
} from '../services/corporate-events/gemini-corporate-event-analyzer.js';
import type { DeduplicatedCandidate } from '../services/corporate-events/event-prefilter.js';
import type { MonitoredInvestmentTarget } from '../types/corporate-event.js';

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
});
