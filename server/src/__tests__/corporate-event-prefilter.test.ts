import { describe, expect, it } from 'vitest';
import { inferDeterministicThemeKey } from '../services/corporate-events/corporate-event-grouping.js';
import {
  classifyEventTypeByKeywords,
  findAlreadyAppliedOrder,
  isImportantUnstructuredEventByKeywords,
  isMonitoredInvestmentEligible,
  isProceduralVotingDocument,
  isRoutineIncomeEvent,
  prefilterAndDeduplicateCandidates,
} from '../services/corporate-events/event-prefilter.js';
import type { RawCorporateEventCandidate } from '../types/corporate-event.js';

describe('isMonitoredInvestmentEligible', () => {
  it('monitors active stocks with positive quantity, planned buy, or explicit opt-in', () => {
    expect(
      isMonitoredInvestmentEligible({
        type: 'STOCK',
        archivedAt: null,
        positionQuantity: 100,
        targetBuyQuantity: null,
        monitorCorporateEvents: false,
      }),
    ).toBe(true);

    expect(
      isMonitoredInvestmentEligible({
        type: 'STOCK',
        archivedAt: null,
        positionQuantity: 0,
        targetBuyQuantity: 50,
        monitorCorporateEvents: false,
      }),
    ).toBe(true);

    expect(
      isMonitoredInvestmentEligible({
        type: 'STOCK',
        archivedAt: null,
        positionQuantity: 0,
        targetBuyQuantity: null,
        monitorCorporateEvents: true,
      }),
    ).toBe(true);
  });

  it('excludes unfollowed 0-quantity watchlist stocks, archived stocks, and non-stocks', () => {
    expect(
      isMonitoredInvestmentEligible({
        type: 'STOCK',
        archivedAt: null,
        positionQuantity: 0,
        targetBuyQuantity: 0,
        monitorCorporateEvents: false,
      }),
    ).toBe(false);

    expect(
      isMonitoredInvestmentEligible({
        type: 'STOCK',
        archivedAt: new Date(),
        positionQuantity: 100,
        targetBuyQuantity: 50,
        monitorCorporateEvents: true,
      }),
    ).toBe(false);

    expect(
      isMonitoredInvestmentEligible({
        type: 'TREASURY',
        archivedAt: null,
        positionQuantity: 10,
        targetBuyQuantity: 5,
        monitorCorporateEvents: true,
      }),
    ).toBe(false);

    expect(
      isMonitoredInvestmentEligible({
        type: 'FIXED_INCOME',
        archivedAt: null,
        positionQuantity: 1000,
        targetBuyQuantity: null,
        monitorCorporateEvents: true,
      }),
    ).toBe(false);
  });
});

describe('isRoutineIncomeEvent', () => {
  it('excludes routine dividends, JCP, and monthly FII yield reports', () => {
    expect(isRoutineIncomeEvent('Aviso aos Acionistas — Pagamento de Dividendos', 'Aviso aos Acionistas')).toBe(true);
    expect(isRoutineIncomeEvent('Distribuição de Juros sobre o Capital Próprio (JCP)', 'Aviso aos Acionistas')).toBe(true);
    expect(isRoutineIncomeEvent('Aviso aos Cotistas — Distribuição de Rendimentos Mensais', 'Aviso aos Cotistas')).toBe(true);
    expect(isRoutineIncomeEvent('Informe Mensal Estruturado', 'Informe Mensal')).toBe(true);
  });

  it('keeps high-signal corporate actions and assemblies', () => {
    expect(isRoutineIncomeEvent('Fato Relevante — Desdobramento de Ações na proporção 2:1', 'Fato Relevante')).toBe(false);
    expect(isRoutineIncomeEvent('Aviso aos Acionistas — Bonificação de 10% em ações', 'Aviso aos Acionistas')).toBe(false);
    expect(isRoutineIncomeEvent('Edital de Convocação de AGE para aprovação de incorporação', 'Assembleia')).toBe(false);
    expect(isRoutineIncomeEvent('Fato Relevante — Fusão e reorganização societária', 'Fato Relevante')).toBe(false);
    expect(isRoutineIncomeEvent('Aviso aos Cotistas — Amortização parcial de cotas', 'Aviso aos Cotistas')).toBe(false);
    expect(isRoutineIncomeEvent('Consulta Formal — Subscrição de novas cotas', 'Consulta Formal')).toBe(false);
  });
});

describe('isProceduralVotingDocument & isImportantUnstructuredEventByKeywords', () => {
  it('identifies purely procedural voting companion documents while keeping substantive assembly notices', () => {
    expect(
      isProceduralVotingDocument('Assembleia — AGO — Boletim de voto a distância', 'Assembleia'),
    ).toBe(true);
    expect(
      isProceduralVotingDocument('Assembleia — AGE — Mapa de votação sintético escriturador', 'Assembleia'),
    ).toBe(true);
    expect(
      isProceduralVotingDocument('Assembleia — AGO — Mapa final de votação detalhado', 'Assembleia'),
    ).toBe(true);
    expect(
      isProceduralVotingDocument('Assembleia — AGO — Manual para participação', 'Assembleia'),
    ).toBe(true);
    expect(
      isProceduralVotingDocument('Assembleia — AGE — Edital de Convocação — Incorporação', 'Assembleia'),
    ).toBe(false);
    expect(
      isProceduralVotingDocument('Assembleia — AGO — Aprovação das contas do exercício', 'Assembleia'),
    ).toBe(false);
  });

  it('in KEYWORD_ONLY fallback, keeps mergers/incorporations/structural changes and suppresses routine votings', () => {
    expect(
      isImportantUnstructuredEventByKeywords(
        'VOTING',
        'Assembleia — AGE — Aprovação de fusão e incorporação de ações',
        'Assembleia',
        'Assunto: Fusão com Empresa X',
      ),
    ).toBe(true);
    expect(
      isImportantUnstructuredEventByKeywords(
        'VOTING',
        'Consulta Formal — Troca de gestor e taxa de administração',
        'Assembleia',
        'FII consulta formal',
      ),
    ).toBe(true);
    expect(
      isImportantUnstructuredEventByKeywords(
        'INCORPORATION',
        'Fato Relevante — Incorporação',
        'Fato Relevante',
      ),
    ).toBe(true);

    // Routine or less important votings and minor market notices should NOT alert
    expect(
      isImportantUnstructuredEventByKeywords(
        'VOTING',
        'Assembleia — AGO — Aprovação das contas e eleição do conselho fiscal',
        'Assembleia',
        'Remuneração global dos administradores',
      ),
    ).toBe(false);
    expect(
      isImportantUnstructuredEventByKeywords(
        'VOTING',
        'Convocação de AGE',
        'Assembleia',
        'Assembleia Geral Extraordinária',
      ),
    ).toBe(false);
    expect(
      isImportantUnstructuredEventByKeywords(
        'OTHER',
        'Comunicado ao Mercado — Esclarecimentos sobre oscilação atípica',
        'Comunicado ao Mercado',
      ),
    ).toBe(false);

    // Negated bonus phrase ("sem bonificação") must NOT be classified as BONUS or bonificacao theme
    expect(
      classifyEventTypeByKeywords(
        'Assembleia — AGE — Aumento do Capital Social mediante Capitalização de Reservas de Lucros sem bonificação de ações.||Reforma Estatutária',
        'Assembleia',
      ),
    ).toBe('VOTING');
    expect(
      inferDeterministicThemeKey(
        'VOTING',
        'Aumento do Capital Social mediante Capitalização de Reservas de Lucros sem bonificação de ações',
        'Assembleia',
      ),
    ).not.toBe('bonificacao');

    // Routine debenture financial settlement ("Liquidação da 16ª Emissão de Debêntures") must NOT
    // trigger fund-liquidation importance or theme key, while real fund liquidation still does.
    expect(
      isImportantUnstructuredEventByKeywords(
        'OTHER',
        'Comunicado ao Mercado — Liquidação da 16ª Emissão de Debêntures - AXIA Energia',
        'Comunicado ao Mercado',
      ),
    ).toBe(false);
    expect(
      inferDeterministicThemeKey(
        'OTHER',
        'Comunicado ao Mercado — Liquidação da 16ª Emissão de Debêntures - AXIA Energia',
        'Comunicado ao Mercado',
      ),
    ).toBeNull();
    expect(
      isImportantUnstructuredEventByKeywords(
        'VOTING',
        'Assembleia — AGE — Liquidação do fundo imobiliário',
        'Assembleia',
      ),
    ).toBe(true);
    expect(
      inferDeterministicThemeKey(
        'VOTING',
        'Assembleia — AGE — Liquidação do fundo imobiliário',
        'Assembleia',
      ),
    ).toBe('liquidacao-fundo');
  });
});

describe('prefilterAndDeduplicateCandidates', () => {
  it('merges equivalent cross-source splits (Yahoo + B3) within ±5 days into one candidate', () => {
    const yahooSplit: RawCorporateEventCandidate = {
      investmentId: 'inv-1',
      ticker: 'WEGE3',
      sourceKey: 'yahoo_splits',
      sourceName: 'Yahoo Finance Splits',
      sourceUrl: 'https://finance.yahoo.com/quote/WEGE3.SA/',
      typeHint: 'SPLIT',
      isStructured: true,
      category: 'SPLIT',
      title: 'Desdobramento 2:1 — WEGE3',
      rawDetails: 'Yahoo split 2:1',
      eventDate: '2026-12-10',
      announcedAt: null,
      splitFactorHint: 2,
      bonusRatioHint: null,
      bonusUnitCostHint: null,
      newTickerHint: null,
      externalProtocolId: null,
    };

    const b3Split: RawCorporateEventCandidate = {
      investmentId: 'inv-1',
      ticker: 'WEGE3',
      sourceKey: 'b3_supplement',
      sourceName: 'B3 Listed Supplement',
      sourceUrl: 'https://www.b3.com.br/',
      typeHint: 'SPLIT',
      isStructured: true,
      category: 'DESDOBRAMENTO',
      title: 'DESDOBRAMENTO — WEGE3 (100,00)',
      rawDetails: 'B3 split 100%',
      eventDate: '2026-12-11',
      announcedAt: '2026-12-01T12:00:00.000Z',
      splitFactorHint: 2,
      bonusRatioHint: null,
      bonusUnitCostHint: null,
      newTickerHint: null,
      externalProtocolId: null,
    };

    const routineDiv: RawCorporateEventCandidate = {
      investmentId: 'inv-1',
      ticker: 'WEGE3',
      sourceKey: 'cvm_ipe',
      sourceName: 'CVM Dados Abertos (IPE)',
      sourceUrl: null,
      typeHint: 'OTHER',
      isStructured: false,
      category: 'Aviso aos Acionistas',
      title: 'Pagamento de JCP trimestral',
      rawDetails: 'Distribuição de juros sobre capital próprio',
      eventDate: '2026-12-12',
      announcedAt: null,
      splitFactorHint: null,
      bonusRatioHint: null,
      bonusUnitCostHint: null,
      newTickerHint: null,
      externalProtocolId: 'prot-999',
    };

    const deduped = prefilterAndDeduplicateCandidates([yahooSplit, b3Split, routineDiv]);

    expect(deduped).toHaveLength(1);
    expect(deduped[0]?.mergedSources).toEqual(['Yahoo Finance Splits', 'B3 Listed Supplement']);
    expect(deduped[0]?.fingerprint).toBe('corp:inv-1:SPLIT:2026-12-10:2.0000');
  });

  it('drops procedural voting tally/ballot filings while preserving substantive assembly notices for AI analysis', () => {
    const ballot: RawCorporateEventCandidate = {
      investmentId: 'inv-1',
      ticker: 'WEGE3',
      sourceKey: 'cvm_ipe',
      sourceName: 'CVM Dados Abertos (IPE)',
      sourceUrl: null,
      typeHint: 'VOTING',
      isStructured: false,
      category: 'Assembleia',
      title: 'Assembleia — AGO — Boletim de voto a distância',
      rawDetails: 'Categoria: Assembleia | Tipo: AGO | Espécie: Boletim de voto a distância',
      eventDate: '2026-12-12',
      announcedAt: null,
      splitFactorHint: null,
      bonusRatioHint: null,
      bonusUnitCostHint: null,
      newTickerHint: null,
      externalProtocolId: 'prot-bvd',
    };

    const substantiveVote: RawCorporateEventCandidate = {
      ...ballot,
      title: 'Assembleia — AGO — Aprovação das contas do exercício',
      rawDetails: 'Categoria: Assembleia | Tipo: AGO | Espécie: Edital de Convocação | Assunto: Aprovação das contas',
      externalProtocolId: 'prot-ago',
    };

    const deduped = prefilterAndDeduplicateCandidates([ballot, substantiveVote]);
    expect(deduped).toHaveLength(1);
    expect(deduped[0]?.externalProtocolId).toBe('prot-ago');
  });
});

describe('findAlreadyAppliedOrder', () => {
  const orders = [
    { id: 'ord-split', type: 'SPLIT' as const, quantity: 2, price: 0, orderDate: '2026-12-12' },
    { id: 'ord-bonus', type: 'BONUS' as const, quantity: 10, price: 15.5, orderDate: '2026-12-08' },
  ];

  it('detects matching SPLIT order within ±5 days and 1% factor tolerance', () => {
    const match = findAlreadyAppliedOrder(orders, 'SPLIT', '2026-12-10', 2.01);
    expect(match?.orderId).toBe('ord-split');

    // Beyond ±5 days -> null
    expect(findAlreadyAppliedOrder(orders, 'SPLIT', '2026-12-20', 2)).toBeNull();

    // Incompatible factor (>1% diff) -> null
    expect(findAlreadyAppliedOrder(orders, 'SPLIT', '2026-12-12', 3)).toBeNull();
  });

  it('detects matching BONUS order within ±5 days', () => {
    const match = findAlreadyAppliedOrder(orders, 'BONUS', '2026-12-10', null);
    expect(match?.orderId).toBe('ord-bonus');

    expect(findAlreadyAppliedOrder(orders, 'BONUS', '2026-12-20', null)).toBeNull();
  });
});
