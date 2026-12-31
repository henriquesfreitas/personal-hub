import { describe, expect, it } from 'vitest';
import {
  consolidateAnalyzedEvents,
  inferDeterministicThemeKey,
  mergeEventUpdates,
  normalizeThemeKey,
  type GroupableAnalyzedEvent,
} from '../services/corporate-events/corporate-event-grouping.js';
import type {
  CorporateEventSuggestedAction,
  ExistingPendingCorporateEventContext,
} from '../types/corporate-event.js';

function makeSuggestedAction(
  overrides: Partial<CorporateEventSuggestedAction> = {},
): CorporateEventSuggestedAction {
  return {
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
    suggestedComment: 'Comentário padrão',
    importanceReason: null,
    alreadyAppliedOrderId: null,
    alreadyAppliedOrderSummary: null,
    ...overrides,
  };
}

function makeAnalyzed(overrides: Partial<GroupableAnalyzedEvent> = {}): GroupableAnalyzedEvent {
  return {
    fingerprint: 'corp:inv-sanb:cvm_ipe:prot-1',
    investmentId: 'inv-sanb',
    isImportant: true,
    isStructured: false,
    type: 'MATERIAL_FACT',
    title: 'Fato Relevante — Lançamento da Oferta Pública de Ações',
    summary: 'Santander anunciou o lançamento da oferta pública de ações.',
    eventDate: '2026-12-23',
    announcedAt: '2026-12-23T12:00:00.000Z',
    sourceName: 'CVM Dados Abertos (IPE)',
    sourceUrl: 'https://www.rad.cvm.gov.br/doc/1',
    aiConfidence: 'HIGH',
    themeKey: 'oferta-publica-acoes',
    mergeIntoEventId: null,
    updateSummary: 'Lançamento da oferta pública de ações.',
    hasNewUpdate: true,
    suggestedAction: makeSuggestedAction({
      importanceReason: 'Lançamento de oferta pública de ações',
    }),
    ...overrides,
  };
}

describe('normalizeThemeKey & inferDeterministicThemeKey', () => {
  it('normalizes theme keys consistently and rejects generic slugs', () => {
    expect(normalizeThemeKey('Oferta Pública de Ações')).toBe('oferta-publica-acoes');
    expect(normalizeThemeKey('  oferta-publica-acoes  ')).toBe('oferta-publica-acoes');
    expect(normalizeThemeKey('Fato Relevante')).toBeNull();
    expect(normalizeThemeKey('other')).toBeNull();
    expect(normalizeThemeKey('ab')).toBeNull();
  });

  it('distinguishes public share offerings from OPA/delisting and returns null for generic filings', () => {
    expect(
      inferDeterministicThemeKey(
        'MATERIAL_FACT',
        'Fato Relevante — Lançamento da Oferta Pública de Ações',
      ),
    ).toBe('oferta-publica-acoes');
    expect(
      inferDeterministicThemeKey(
        'MATERIAL_FACT',
        'Aviso ao Mercado — Encerramento da Distribuição Pública de Units',
      ),
    ).toBe('oferta-publica-acoes');
    expect(
      inferDeterministicThemeKey(
        'OPA_DELISTING',
        'Fato Relevante — Oferta Pública de Aquisição (OPA) para fechamento de capital',
      ),
    ).toBe('opa-deslistagem');
    expect(
      inferDeterministicThemeKey('MATERIAL_FACT', 'Fato Relevante — Mudança na diretoria'),
    ).toBeNull();
  });
});

describe('consolidateAnalyzedEvents', () => {
  it('groups multiple same-run filings on the same ticker/theme into one event with deduplicated updates', () => {
    const launch = makeAnalyzed({
      fingerprint: 'corp:inv-sanb:cvm_ipe:prot-launch',
      eventDate: '2026-12-23',
      title: 'Fato Relevante — Lançamento da Oferta Pública de Ações',
      updateSummary: 'Lançamento da oferta pública de ações.',
      sourceUrl: 'https://www.rad.cvm.gov.br/doc/launch',
    });
    const companionDuplicate = makeAnalyzed({
      fingerprint: 'corp:inv-sanb:cvm_ipe:prot-aviso',
      eventDate: '2026-12-23',
      title: 'Aviso ao Mercado — Oferta Pública de Ações',
      updateSummary: '',
      hasNewUpdate: false,
      sourceUrl: 'https://www.rad.cvm.gov.br/doc/aviso',
    });
    const pricing = makeAnalyzed({
      fingerprint: 'corp:inv-sanb:cvm_ipe:prot-pricing',
      eventDate: '2026-12-26',
      announcedAt: '2026-12-26T12:00:00.000Z',
      title: 'Oferta Pública de Ações — Precificação',
      summary: 'Oferta precificada em R$ 28,50 por unit após bookbuilding.',
      updateSummary: 'Precificação definida em R$ 28,50 por unit.',
      sourceUrl: 'https://www.rad.cvm.gov.br/doc/pricing',
      suggestedAction: makeSuggestedAction({
        importanceReason: 'Atualização da oferta pública: precificação em R$ 28,50',
      }),
    });

    const result = consolidateAnalyzedEvents([launch, companionDuplicate, pricing], {
      nowIso: '2026-12-28T15:00:00.000Z',
    });

    expect(result.ignoredEvents).toHaveLength(0);
    expect(result.groupedEvents).toHaveLength(1);

    const grouped = result.groupedEvents[0]!;
    expect(grouped.fingerprint).toBe('corp:inv-sanb:cvm_ipe:prot-launch');
    expect(grouped.sourceFingerprints).toEqual([
      'corp:inv-sanb:cvm_ipe:prot-launch',
      'corp:inv-sanb:cvm_ipe:prot-aviso',
      'corp:inv-sanb:cvm_ipe:prot-pricing',
    ]);
    expect(grouped.title).toBe('Oferta Pública de Ações — Precificação');
    expect(grouped.eventDate).toBe('2026-12-26');
    expect(grouped.sourceUrl).toBe('https://www.rad.cvm.gov.br/doc/pricing');
    expect(grouped.updates).toHaveLength(2);
    expect(grouped.updates[0]?.summary).toBe('Precificação definida em R$ 28,50 por unit.');
    expect(grouped.updates[1]?.summary).toBe('Lançamento da oferta pública de ações.');
    expect(grouped.suggestedAction.importanceReason).toBe(
      'Atualização da oferta pública: precificação em R$ 28,50',
    );
  });

  it('links follow-up filings to an existing PENDING event of the same ticker and preserves structured order fields', () => {
    const existingPending: ExistingPendingCorporateEventContext = {
      id: 'evt-split-1',
      investmentId: 'inv-wege',
      ticker: 'WEGE3',
      fingerprint: 'corp:inv-wege:SPLIT:2026-12-20:2.0000',
      themeKey: 'desdobramento',
      sourceFingerprints: ['corp:inv-wege:SPLIT:2026-12-20:2.0000'],
      type: 'SPLIT',
      title: 'Desdobramento 2:1 — WEGE3',
      summary: 'Desdobramento 2:1 detectado.',
      eventDate: '2026-12-20',
      announcedAt: null,
      sourceName: 'Yahoo Finance Splits',
      sourceUrl: 'https://finance.yahoo.com/quote/WEGE3.SA/',
      aiConfidence: 'DETERMINISTIC',
      updates: [],
      suggestedAction: makeSuggestedAction({
        applyOrder: true,
        orderType: 'SPLIT',
        splitFactor: 2,
        adjustTargets: true,
        targetFactor: 2,
        orderDate: '2026-12-20',
      }),
      notifiedAt: '2026-12-20T12:30:00.000Z',
    };

    const structuredSplit = makeAnalyzed({
      fingerprint: 'corp:inv-wege:SPLIT:2026-12-20:2.0000',
      investmentId: 'inv-wege',
      isStructured: true,
      type: 'SPLIT',
      themeKey: 'desdobramento',
      title: 'Desdobramento 2:1 — WEGE3',
      eventDate: '2026-12-20',
      suggestedAction: makeSuggestedAction({
        applyOrder: true,
        orderType: 'SPLIT',
        splitFactor: 2,
        adjustTargets: true,
        targetFactor: 2,
        orderDate: '2026-12-20',
      }),
    });

    const cvmFollowup = makeAnalyzed({
      fingerprint: 'corp:inv-wege:cvm_ipe:prot-split-notice',
      investmentId: 'inv-wege',
      isStructured: false,
      type: 'MATERIAL_FACT',
      themeKey: 'desdobramento',
      mergeIntoEventId: 'evt-split-1',
      eventDate: '2026-12-22',
      title: 'Aviso aos Acionistas — Data-ex do Desdobramento',
      updateSummary: 'Confirmada data de crédito das novas ações desdobradas.',
      suggestedAction: makeSuggestedAction({
        applyOrder: false,
        orderType: null,
      }),
    });

    const sameBatchResult = consolidateAnalyzedEvents([structuredSplit, cvmFollowup]);
    expect(sameBatchResult.groupedEvents).toHaveLength(1);
    expect(sameBatchResult.groupedEvents[0]?.type).toBe('SPLIT');
    expect(sameBatchResult.groupedEvents[0]?.suggestedAction.applyOrder).toBe(true);
    expect(sameBatchResult.groupedEvents[0]?.suggestedAction.splitFactor).toBe(2);
    expect(sameBatchResult.groupedEvents[0]?.suggestedAction.actionSeverity).toBe('HIGH');

    const followupOnlyResult = consolidateAnalyzedEvents([cvmFollowup], {
      existingPendingByInvestment: new Map([['inv-wege', [existingPending]]]),
    });
    expect(followupOnlyResult.groupedEvents).toHaveLength(1);
    expect(followupOnlyResult.groupedEvents[0]?.mergeTargetEventId).toBe('evt-split-1');
  });

  it('preserves HIGH severity and actionSummary when an unstructured LOW follow-up merges with a structured mutation', () => {
    const structuredBonus = makeAnalyzed({
      fingerprint: 'corp:inv-itub:BONUS:2026-12-20:0.1000',
      investmentId: 'inv-itub',
      isStructured: true,
      type: 'BONUS',
      themeKey: 'bonificacao',
      title: 'Bonificação 10% — ITUB3',
      eventDate: '2026-12-20',
      suggestedAction: makeSuggestedAction({
        applyOrder: true,
        orderType: 'BONUS',
        bonusRatio: 0.1,
        bonusQuantity: 10,
        adjustTargets: true,
        targetFactor: 1.1,
        actionSeverity: 'HIGH',
        actionSummary: 'Ação necessária: aprove a bonificação e preencha o custo IRPF.',
      }),
    });
    const infoFollowup = makeAnalyzed({
      fingerprint: 'corp:inv-itub:cvm_ipe:prot-bonus-note',
      investmentId: 'inv-itub',
      isStructured: false,
      type: 'MATERIAL_FACT',
      themeKey: 'bonificacao',
      eventDate: '2026-12-21',
      title: 'Aviso aos Acionistas — Frações de Bonificação',
      updateSummary: 'Detalhes sobre leilão de frações publicados.',
      suggestedAction: makeSuggestedAction({
        applyOrder: false,
        actionSeverity: 'LOW',
        actionSummary: 'Apenas acompanhamento sobre frações.',
      }),
    });

    const result = consolidateAnalyzedEvents([structuredBonus, infoFollowup]);
    expect(result.groupedEvents).toHaveLength(1);
    expect(result.groupedEvents[0]?.suggestedAction.applyOrder).toBe(true);
    expect(result.groupedEvents[0]?.suggestedAction.actionSeverity).toBe('HIGH');
    expect(result.groupedEvents[0]?.suggestedAction.actionSummary).toContain('custo IRPF');
  });

  it('prevents redundant hasNewUpdate=false companions and LOW follow-ups from downgrading HIGH/OPA events', () => {
    const highRisk = makeAnalyzed({
      fingerprint: 'corp:inv-oibr:cvm_ipe:prot-rj-1',
      investmentId: 'inv-oibr',
      type: 'MATERIAL_FACT',
      themeKey: 'recuperacao-judicial',
      eventDate: '2026-12-20',
      announcedAt: '2026-12-20T10:00:00.000Z',
      title: 'Fato Relevante — Pedido de Recuperação Judicial',
      hasNewUpdate: true,
      suggestedAction: makeSuggestedAction({
        actionSeverity: 'HIGH',
        actionSummary: 'Atenção grave: recuperação judicial em curso.',
      }),
    });
    const redundantCompanion = makeAnalyzed({
      fingerprint: 'corp:inv-oibr:cvm_ipe:prot-rj-2',
      investmentId: 'inv-oibr',
      type: 'MATERIAL_FACT',
      themeKey: 'recuperacao-judicial',
      eventDate: '2026-12-20',
      announcedAt: '2026-12-20T11:00:00.000Z',
      title: 'Comunicado complementar — Recuperação Judicial',
      hasNewUpdate: false,
      updateSummary: '',
      suggestedAction: makeSuggestedAction({
        actionSeverity: 'LOW',
        actionSummary: 'Nenhuma ação necessária.',
      }),
    });

    const companionResult = consolidateAnalyzedEvents([highRisk, redundantCompanion]);
    expect(companionResult.groupedEvents).toHaveLength(1);
    expect(companionResult.groupedEvents[0]?.suggestedAction.actionSeverity).toBe('HIGH');
    expect(companionResult.groupedEvents[0]?.suggestedAction.actionSummary).toContain(
      'recuperação judicial',
    );

    const opaMain = makeAnalyzed({
      fingerprint: 'corp:inv-opa:cvm_ipe:prot-opa-1',
      investmentId: 'inv-opa',
      type: 'OPA_DELISTING',
      themeKey: 'opa-deslistagem',
      eventDate: '2026-12-20',
      title: 'Fato Relevante — OPA para fechamento de capital',
      hasNewUpdate: true,
      suggestedAction: makeSuggestedAction({
        actionSeverity: 'HIGH',
        actionSummary: 'Atenção grave: OPA — verifique prazo de adesão.',
      }),
    });
    const opaLowFollowup = makeAnalyzed({
      fingerprint: 'corp:inv-opa:cvm_ipe:prot-opa-2',
      investmentId: 'inv-opa',
      type: 'MATERIAL_FACT',
      themeKey: 'opa-deslistagem',
      eventDate: '2026-12-22',
      title: 'Comunicado — Esclarecimento operacional sobre a OPA',
      updateSummary: 'Esclarecimento operacional publicado.',
      hasNewUpdate: true,
      suggestedAction: makeSuggestedAction({
        actionSeverity: 'LOW',
        actionSummary: 'Apenas acompanhamento.',
      }),
    });

    const opaResult = consolidateAnalyzedEvents([opaMain, opaLowFollowup]);
    expect(opaResult.groupedEvents).toHaveLength(1);
    expect(opaResult.groupedEvents[0]?.type).toBe('OPA_DELISTING');
    expect(opaResult.groupedEvents[0]?.suggestedAction.actionSeverity).toBe('HIGH');
    expect(opaResult.groupedEvents[0]?.suggestedAction.actionSummary).toContain('OPA');
  });

  it('deduplicates identical date+summary entries when merging update timelines', () => {
    const merged = mergeEventUpdates(
      [
        {
          fingerprint: 'fp-1',
          date: '2026-12-23',
          title: 'Lançamento',
          summary: 'Lançamento da oferta pública de ações.',
          sourceName: 'CVM',
          sourceUrl: 'https://example.com/1',
          recordedAt: '2026-12-23T12:00:00.000Z',
        },
      ],
      [
        {
          fingerprint: 'fp-2',
          date: '2026-12-23',
          title: 'Lançamento (Aviso)',
          summary: 'Lançamento da oferta pública de ações.',
          sourceName: 'CVM',
          sourceUrl: 'https://example.com/2',
          recordedAt: '2026-12-23T13:00:00.000Z',
        },
        {
          fingerprint: 'fp-3',
          date: '2026-12-26',
          title: 'Precificação',
          summary: 'Precificação definida em R$ 28,50.',
          sourceName: 'CVM',
          sourceUrl: 'https://example.com/3',
          recordedAt: '2026-12-26T12:00:00.000Z',
        },
      ],
    );

    expect(merged).toHaveLength(2);
    expect(merged[0]?.fingerprint).toBe('fp-3');
    expect(merged[1]?.date).toBe('2026-12-23');
  });
});
