import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CorporateEventsBanner } from '@/components/CorporateEventsBanner';
import {
  computeApprovalPreview,
  CorporateEventReviewDialog,
} from '@/components/CorporateEventReviewDialog';
import { CorporateEventRunLogsDialog } from '@/components/CorporateEventRunLogsDialog';
import { InvestmentTable } from '@/components/InvestmentTable';
import { CommentModal } from '@/components/CommentModal';
import type { CorporateEventCheckRun, CorporateEventItem } from '@/types/corporate-event';
import type { InvestmentListItem } from '@/types/investment';

const mockApproveMutate = vi.fn();
const mockDismissMutate = vi.fn();
const mockReopenMutate = vi.fn();
const mockUpdateMonitoringMutate = vi.fn();

let mockEventsItems: CorporateEventItem[] = [];
let mockRunsData: CorporateEventCheckRun[] = [];

vi.mock('@/hooks/useCorporateEvents', () => ({
  useCorporateEvents: () => ({
    data: {
      items: mockEventsItems,
      pendingCount: mockEventsItems.filter((e) => e.status === 'PENDING').length,
      counts: {
        pending: mockEventsItems.filter((e) => e.status === 'PENDING').length,
        approved: mockEventsItems.filter((e) => e.status === 'APPROVED').length,
        dismissed: mockEventsItems.filter((e) => e.status === 'DISMISSED').length,
      },
      activeRun: null,
    },
    isLoading: false,
    isError: false,
    error: null,
  }),
  useApproveCorporateEvent: () => ({ mutate: mockApproveMutate, isPending: false }),
  useDismissCorporateEvent: () => ({ mutate: mockDismissMutate, isPending: false }),
  useReopenCorporateEvent: () => ({ mutate: mockReopenMutate, isPending: false }),
  useCorporateEventRuns: () => ({
    data: { runs: mockRunsData },
    isLoading: false,
    isError: false,
    error: null,
  }),
}));

vi.mock('@/hooks/useInvestments', () => ({
  useUpdateTargetPrices: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateCurrentValue: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateInvestmentSector: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateInvestmentRecommendation: () => ({ mutate: vi.fn(), isPending: false }),
  useInvestmentPriceHistory: () => ({ data: [], isLoading: false, isError: false }),
  useUpdateCorporateEventMonitoring: () => ({
    mutate: mockUpdateMonitoringMutate,
    isPending: false,
  }),
}));

vi.mock('@/hooks/useComments', () => ({
  useComments: () => ({ data: [], isLoading: false, isError: false }),
  useLatestCommentDates: () => ({ data: {}, isLoading: false, isError: false }),
  useCreateComment: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateComment: () => ({ mutate: vi.fn(), isPending: false }),
  useDeleteComment: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock('@/hooks/useOrders', () => ({
  useOrders: () => ({ data: [], isLoading: false, isError: false }),
}));

vi.mock('@/hooks/usePortfolioComments', () => ({
  usePortfolioComments: () => ({ data: [], isLoading: false, isError: false, refetch: vi.fn() }),
  useCreatePortfolioComment: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdatePortfolioComment: () => ({ mutate: vi.fn(), isPending: false }),
  useDeletePortfolioComment: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock('@tanstack/react-query', () => ({
  useQueries: () => [],
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  mockEventsItems = [];
  mockRunsData = [];
});

function makeInvestment(overrides: Partial<InvestmentListItem> = {}): InvestmentListItem {
  return {
    id: 'inv-1',
    ticker: 'WEGE3',
    type: 'STOCK',
    sector: 'Indústria',
    archivedAt: null,
    targetSellPrice: '60',
    targetBuyPrice: '40',
    targetBuyQuantity: '10',
    targetSellQuantity: null,
    recommendation: 4,
    currentValue: null,
    treasuryProductId: null,
    treasuryProductName: null,
    monitorCorporateEvents: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    position: { quantity: '100', averagePrice: '40' },
    quote: { currentPrice: 50, dailyChangePercent: 1.0 },
    ...overrides,
  };
}

function makeEvent(overrides: Partial<CorporateEventItem> = {}): CorporateEventItem {
  return {
    id: 'evt-1',
    investmentId: 'inv-1',
    fingerprint: 'corp:inv-1:SPLIT:2026-12-15:2.0000',
    type: 'SPLIT',
    status: 'PENDING',
    title: 'Desdobramento 2:1 — WEGE3',
    summary: 'Ações desdobradas 2:1 em 15/12/2026.',
    eventDate: '2026-12-15',
    announcedAt: null,
    sourceName: 'Yahoo Finance Splits',
    sourceUrl: 'https://finance.yahoo.com/quote/WEGE3.SA/',
    aiConfidence: 'HIGH',
    suggestedAction: {
      applyOrder: true,
      orderType: 'SPLIT',
      splitFactor: 2,
      bonusRatio: null,
      bonusQuantity: null,
      bonusUnitCost: null,
      orderDate: '2026-12-15',
      adjustTargets: true,
      targetFactor: 2,
      renameTicker: false,
      newTicker: null,
      suggestedComment: '[2026-12-15] Desdobramento 2:1 — WEGE3',
      alreadyAppliedOrderId: null,
      alreadyAppliedOrderSummary: null,
    },
    appliedAction: null,
    appliedOrderId: null,
    appliedCommentId: null,
    notifiedAt: null,
    resolvedAt: null,
    createdAt: '2026-12-15T12:00:00.000Z',
    updatedAt: '2026-12-15T12:00:00.000Z',
    investment: {
      id: 'inv-1',
      ticker: 'WEGE3',
      sector: 'Indústria',
      archivedAt: null,
      monitorCorporateEvents: false,
      position: { quantity: '100.00000000', averagePrice: '40.00000000' },
      targetBuyPrice: '40',
      targetSellPrice: '60',
      targetBuyQuantity: '10',
      targetSellQuantity: '5',
    },
    ...overrides,
  };
}

describe('computeApprovalPreview', () => {
  it('calculates exact Before → After for SPLIT, REVERSE_SPLIT, BONUS, and TICKER_CHANGE', () => {
    const split = computeApprovalPreview({
      ticker: 'WEGE3',
      quantity: 100,
      averagePrice: 40,
      targetBuyPrice: 36,
      targetSellPrice: 60,
      targetBuyQuantity: 10,
      targetSellQuantity: 5,
      applyOrder: true,
      orderType: 'SPLIT',
      orderQuantity: 2,
      orderPrice: 0,
      adjustTargets: true,
      targetFactor: 2,
      renameTicker: false,
      newTicker: '',
    });
    expect(split.afterQuantity).toBe(200);
    expect(split.afterAveragePrice).toBe(20);
    expect(split.afterTargetBuyPrice).toBe(18);
    expect(split.afterTargetSellPrice).toBe(30);
    expect(split.afterTargetBuyQuantity).toBe(20);
    expect(split.afterTargetSellQuantity).toBe(10);

    const reverseSplit = computeApprovalPreview({
      ticker: 'OIBR3',
      quantity: 1000,
      averagePrice: 1,
      targetBuyPrice: null,
      targetSellPrice: 2,
      targetBuyQuantity: null,
      targetSellQuantity: null,
      applyOrder: true,
      orderType: 'SPLIT',
      orderQuantity: 0.1,
      orderPrice: 0,
      adjustTargets: true,
      targetFactor: 0.1,
      renameTicker: false,
      newTicker: '',
    });
    expect(reverseSplit.afterQuantity).toBe(100);
    expect(reverseSplit.afterAveragePrice).toBe(10);
    expect(reverseSplit.afterTargetSellPrice).toBe(20);

    const bonus = computeApprovalPreview({
      ticker: 'ITUB3',
      quantity: 100,
      averagePrice: 30,
      targetBuyPrice: 27.5,
      targetSellPrice: null,
      targetBuyQuantity: null,
      targetSellQuantity: null,
      applyOrder: true,
      orderType: 'BONUS',
      orderQuantity: 10,
      orderPrice: 19,
      adjustTargets: true,
      targetFactor: 1.1,
      renameTicker: false,
      newTicker: '',
    });
    expect(bonus.afterQuantity).toBe(110);
    expect(bonus.afterAveragePrice).toBe(29);
    expect(bonus.afterTargetBuyPrice).toBe(25);

    const rename = computeApprovalPreview({
      ticker: 'OLD3',
      quantity: 50,
      averagePrice: 20,
      targetBuyPrice: null,
      targetSellPrice: null,
      targetBuyQuantity: null,
      targetSellQuantity: null,
      applyOrder: false,
      orderType: null,
      orderQuantity: null,
      orderPrice: null,
      adjustTargets: false,
      targetFactor: null,
      renameTicker: true,
      newTicker: 'new3',
    });
    expect(rename.beforeTicker).toBe('OLD3');
    expect(rename.afterTicker).toBe('NEW3');
    expect(rename.hasAnyMutation).toBe(true);
  });
});

describe('CorporateEventsBanner and InvestmentTable row badge', () => {
  it('displays pending count and ticker pills in banner and opens filtered review on click', async () => {
    const user = userEvent.setup();
    const onSelectTicker = vi.fn();
    const onReviewAll = vi.fn();

    render(
      <CorporateEventsBanner
        pendingEvents={[makeEvent()]}
        isChecking={false}
        language="en"
        onReviewAll={onReviewAll}
        onSelectTicker={onSelectTicker}
        onCheckNow={vi.fn()}
        onOpenRunHistory={vi.fn()}
      />,
    );

    expect(screen.getByText('1 pending corporate event awaiting review')).toBeInTheDocument();
    const wegeBtn = screen.getByRole('button', { name: 'WEGE3' });
    expect(wegeBtn).toHaveAttribute(
      'title',
      'Includes an event requiring action or serious attention',
    );
    await user.click(wegeBtn);
    expect(onSelectTicker).toHaveBeenCalledWith('inv-1');
  });

  it('renders a clickable corporate event alert badge on InvestmentTable rows', async () => {
    const user = userEvent.setup();
    const onBadgeClick = vi.fn();
    const pendingMap = new Map([['inv-1', 2]]);

    render(
      <InvestmentTable
        investments={[makeInvestment()]}
        isLoading={false}
        onAddOrder={vi.fn()}
        onArchive={vi.fn()}
        onTickerClick={vi.fn()}
        pendingEventCountByInvestmentId={pendingMap}
        onCorporateEventBadgeClick={onBadgeClick}
      />,
    );

    const badges = screen.getAllByRole('button', {
      name: /WEGE3: 2 pending corporate events/i,
    });
    expect(badges.length).toBeGreaterThan(0);
    await user.click(badges[0]!);
    expect(onBadgeClick).toHaveBeenCalledWith('inv-1');
  });
});

describe('CorporateEventReviewDialog', () => {
  it('submits editable overrides on Approve & Apply', async () => {
    const user = userEvent.setup();
    mockEventsItems = [makeEvent()];

    render(
      <CorporateEventReviewDialog
        open
        onOpenChange={vi.fn()}
        language="en"
        filterInvestmentId={null}
        onClearFilter={vi.fn()}
        isChecking={false}
        onCheckNow={vi.fn()}
        onOpenRunHistory={vi.fn()}
      />,
    );

    const factorInput = screen.getByLabelText('Split factor');
    await user.clear(factorInput);
    await user.type(factorInput, '3');

    await user.click(screen.getByRole('button', { name: /Approve & Apply/i }));

    expect(mockApproveMutate).toHaveBeenCalledWith(
      {
        id: 'evt-1',
        payload: expect.objectContaining({
          applyOrder: true,
          orderType: 'SPLIT',
          orderQuantity: 3,
          orderPrice: 0,
          adjustTargets: true,
          targetFactor: 2,
          addComment: true,
        }),
      },
      expect.any(Object),
    );
  });

  it('blocks BONUS order approval when IRPF attributed unit cost is missing until filled', async () => {
    const user = userEvent.setup();
    mockEventsItems = [
      makeEvent({
        id: 'evt-bonus',
        type: 'BONUS',
        title: 'Bonificação 10% — WEGE3',
        suggestedAction: {
          applyOrder: true,
          orderType: 'BONUS',
          splitFactor: null,
          bonusRatio: 0.1,
          bonusQuantity: 10,
          bonusUnitCost: null,
          orderDate: '2026-12-15',
          adjustTargets: true,
          targetFactor: 1.1,
          renameTicker: false,
          newTicker: null,
          suggestedComment: 'Bonificação 10%',
          alreadyAppliedOrderId: null,
          alreadyAppliedOrderSummary: null,
        },
      }),
    ];

    render(
      <CorporateEventReviewDialog
        open
        onOpenChange={vi.fn()}
        language="en"
        filterInvestmentId={null}
        onClearFilter={vi.fn()}
        isChecking={false}
        onCheckNow={vi.fn()}
        onOpenRunHistory={vi.fn()}
      />,
    );

    const approveBtn = screen.getByRole('button', { name: /Approve & Apply/i });
    expect(approveBtn).toBeDisabled();
    expect(
      screen.getByText(/IRPF attributed unit cost \(> 0\) is required/i),
    ).toBeInTheDocument();

    await user.type(screen.getByLabelText('Attributed unit cost (R$)'), '18.5');
    expect(approveBtn).toBeEnabled();
  });

  it('renders grouped event updates with Latest badge and expandable earlier updates', async () => {
    const user = userEvent.setup();
    mockEventsItems = [
      makeEvent({
        id: 'evt-sanb-grouped',
        type: 'MATERIAL_FACT',
        title: 'Oferta Pública de Ações — Encerramento',
        summary: 'Oferta pública de ações encerrada.',
        eventDate: '2026-12-28',
        themeKey: 'oferta-publica-acoes',
        investment: {
          ...makeEvent().investment,
          id: 'inv-sanb',
          ticker: 'SANB11',
        },
        updates: [
          {
            fingerprint: 'fp-4',
            date: '2026-12-28',
            title: 'Encerramento',
            summary: 'Encerramento da oferta pública anunciado.',
            sourceName: 'CVM Dados Abertos (IPE)',
            sourceUrl: 'https://www.rad.cvm.gov.br/doc/4',
            recordedAt: '2026-12-28T12:00:00.000Z',
          },
          {
            fingerprint: 'fp-3',
            date: '2026-12-26',
            title: 'Precificação',
            summary: 'Precificação definida em R$ 28,50 por unit.',
            sourceName: 'CVM Dados Abertos (IPE)',
            sourceUrl: 'https://www.rad.cvm.gov.br/doc/3',
            recordedAt: '2026-12-26T12:00:00.000Z',
          },
          {
            fingerprint: 'fp-2',
            date: '2026-12-24',
            title: 'Cronograma',
            summary: 'Alteração no cronograma da oferta.',
            sourceName: 'CVM Dados Abertos (IPE)',
            sourceUrl: 'https://www.rad.cvm.gov.br/doc/2',
            recordedAt: '2026-12-24T12:00:00.000Z',
          },
          {
            fingerprint: 'fp-1',
            date: '2026-12-23',
            title: 'Lançamento',
            summary: 'Lançamento inicial da oferta pública de ações.',
            sourceName: 'CVM Dados Abertos (IPE)',
            sourceUrl: 'https://www.rad.cvm.gov.br/doc/1',
            recordedAt: '2026-12-23T12:00:00.000Z',
          },
        ],
      }),
    ];

    render(
      <CorporateEventReviewDialog
        open
        onOpenChange={vi.fn()}
        language="en"
        filterInvestmentId={null}
        onClearFilter={vi.fn()}
        isChecking={false}
        onCheckNow={vi.fn()}
        onOpenRunHistory={vi.fn()}
      />,
    );

    expect(screen.getByText('4 updates')).toBeInTheDocument();
    expect(screen.getByText('Event updates')).toBeInTheDocument();
    expect(screen.getByText('Latest')).toBeInTheDocument();
    expect(screen.getByText('Encerramento da oferta pública anunciado.')).toBeInTheDocument();
    expect(screen.queryByText('Lançamento inicial da oferta pública de ações.')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Show 1 earlier update' }));
    expect(screen.getByText('Lançamento inicial da oferta pública de ações.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Show fewer updates' }));
    expect(screen.queryByText('Lançamento inicial da oferta pública de ações.')).not.toBeInTheDocument();
  });

  it('renders severity-coded action/concern callouts for HIGH (red), MEDIUM (amber), and LOW (neutral) events', () => {
    mockEventsItems = [
      makeEvent({
        id: 'evt-high',
        type: 'BONUS',
        title: 'Bonificação 10% — WEGE3',
        suggestedAction: {
          ...makeEvent().suggestedAction!,
          applyOrder: true,
          orderType: 'BONUS',
          bonusRatio: 0.1,
          bonusQuantity: 10,
          bonusUnitCost: null,
          actionSeverity: 'HIGH',
          actionSummary: 'Ação necessária: aprove a bonificação e preencha o custo IRPF.',
        },
      }),
      makeEvent({
        id: 'evt-med',
        type: 'VOTING',
        title: 'AGE — Reforma estatutária',
        suggestedAction: {
          ...makeEvent().suggestedAction!,
          applyOrder: false,
          orderType: null,
          adjustTargets: false,
          targetFactor: null,
          renameTicker: false,
          actionSeverity: 'MEDIUM',
          actionSummary: 'Atenção: confira a pauta antes da assembleia.',
        },
      }),
      makeEvent({
        id: 'evt-low-legacy',
        type: 'MATERIAL_FACT',
        title: 'Prorrogação das concessões por 30 anos',
        summary: 'Evento positivo de longo prazo, exigindo apenas monitoramento.',
        suggestedAction: {
          ...makeEvent().suggestedAction!,
          applyOrder: false,
          orderType: null,
          adjustTargets: false,
          targetFactor: null,
          renameTicker: false,
          actionSeverity: null,
          actionSummary: null,
        },
      }),
    ];

    render(
      <CorporateEventReviewDialog
        open
        onOpenChange={vi.fn()}
        language="en"
        filterInvestmentId={null}
        onClearFilter={vi.fn()}
        isChecking={false}
        onCheckNow={vi.fn()}
        onOpenRunHistory={vi.fn()}
      />,
    );

    const dialog = screen.getByRole('dialog');
    const highCallout = dialog.querySelector('[data-severity="HIGH"]');
    const medCallout = dialog.querySelector('[data-severity="MEDIUM"]');
    const lowCallout = dialog.querySelector('[data-severity="LOW"]');

    expect(highCallout).toBeInTheDocument();
    expect(highCallout).toHaveTextContent('Action required / Serious alert:');
    expect(highCallout).toHaveTextContent('Ação necessária: aprove a bonificação e preencha o custo IRPF.');

    expect(medCallout).toBeInTheDocument();
    expect(medCallout).toHaveTextContent('Attention:');
    expect(medCallout).toHaveTextContent('Atenção: confira a pauta antes da assembleia.');

    expect(lowCallout).toBeInTheDocument();
    expect(lowCallout).toHaveTextContent('Monitoring only:');
    expect(lowCallout).toHaveTextContent('No action required right now');
  });

  it('renders the Stock change topic with LIKELY, POSSIBLE (legacy incorporation fallback), and UNLIKELY badges', () => {
    mockEventsItems = [
      makeEvent({
        id: 'evt-sc-likely',
        type: 'SPLIT',
        title: 'Desdobramento 2:1 — WEGE3',
        suggestedAction: {
          ...makeEvent().suggestedAction!,
          stockChangeLikelihood: 'LIKELY',
          stockChangeSummary: 'Quantidade de ações dobra e preço médio cai pela metade.',
        },
      }),
      makeEvent({
        id: 'evt-sc-possible-legacy',
        type: 'VOTING',
        title: 'Assembleia — AGE — Proposta da Administração para Incorporação em 04/01/2027',
        summary: 'A companhia divulgou proposta para AGE tratando de incorporação societária.',
        suggestedAction: {
          ...makeEvent().suggestedAction!,
          applyOrder: false,
          orderType: null,
          adjustTargets: false,
          targetFactor: null,
          renameTicker: false,
          stockChangeLikelihood: null,
          stockChangeSummary: null,
        },
      }),
      makeEvent({
        id: 'evt-sc-unlikely',
        type: 'VOTING',
        title: 'AGE — Incorporação de subsidiária integral',
        summary: 'Reorganização interna sem emissão de novas ações.',
        suggestedAction: {
          ...makeEvent().suggestedAction!,
          applyOrder: false,
          orderType: null,
          adjustTargets: false,
          targetFactor: null,
          renameTicker: false,
          stockChangeLikelihood: 'UNLIKELY',
          stockChangeSummary: 'Sem emissão de novas ações nem alteração de ticker.',
        },
      }),
    ];

    render(
      <CorporateEventReviewDialog
        open
        onOpenChange={vi.fn()}
        language="en"
        filterInvestmentId={null}
        onClearFilter={vi.fn()}
        isChecking={false}
        onCheckNow={vi.fn()}
        onOpenRunHistory={vi.fn()}
      />,
    );

    const dialog = screen.getByRole('dialog');
    const likelyTopic = dialog.querySelector('[data-stock-change="LIKELY"]');
    const possibleTopic = dialog.querySelector('[data-stock-change="POSSIBLE"]');
    const unlikelyTopic = dialog.querySelector('[data-stock-change="UNLIKELY"]');

    expect(likelyTopic).toBeInTheDocument();
    expect(likelyTopic).toHaveTextContent('Stock change:');
    expect(likelyTopic).toHaveTextContent('Likely');
    expect(likelyTopic).toHaveTextContent('Quantidade de ações dobra e preço médio cai pela metade.');

    expect(possibleTopic).toBeInTheDocument();
    expect(possibleTopic).toHaveTextContent('Possible');
    expect(possibleTopic).toHaveTextContent('Depends on approval and final terms');

    expect(unlikelyTopic).toBeInTheDocument();
    expect(unlikelyTopic).toHaveTextContent('Unlikely');
    expect(unlikelyTopic).toHaveTextContent('Sem emissão de novas ações nem alteração de ticker.');
  });
});

describe('CorporateEventRunLogsDialog', () => {
  it('renders run summary and all 4 source logs', () => {
    mockRunsData = [
      {
        id: 'run-1',
        trigger: 'SCHEDULED',
        status: 'SUCCESS',
        startedAt: '2026-12-20T12:30:00.000Z',
        finishedAt: '2026-12-20T12:30:12.000Z',
        tickersCheckedCount: 12,
        sourcesCheckedCount: 4,
        sourcesSucceededCount: 4,
        rawEventsFetchedCount: 5,
        newAlertsCount: 1,
        aiProvider: 'gemini',
        aiModel: 'gemini-3.5-flash-lite',
        aiStatus: 'OK',
        aiErrorMessage: null,
        limitations: [],
        errorMessage: null,
        telegramNotified: true,
        telegramError: null,
        createdAt: '2026-12-20T12:30:00.000Z',
        updatedAt: '2026-12-20T12:30:12.000Z',
        sourceLogs: [
          {
            id: 'log-1',
            runId: 'run-1',
            sourceKey: 'yahoo_splits',
            sourceName: 'Yahoo Finance Splits',
            status: 'OK',
            httpStatus: 200,
            itemsFetched: 2,
            eventsMatched: 1,
            durationMs: 320,
            warningMessage: null,
            errorMessage: null,
            createdAt: '2026-12-20T12:30:01.000Z',
          },
          {
            id: 'log-2',
            runId: 'run-1',
            sourceKey: 'b3_supplement',
            sourceName: 'B3 Listed Supplement',
            status: 'OK',
            httpStatus: 200,
            itemsFetched: 4,
            eventsMatched: 1,
            durationMs: 410,
            warningMessage: null,
            errorMessage: null,
            createdAt: '2026-12-20T12:30:02.000Z',
          },
          {
            id: 'log-3',
            runId: 'run-1',
            sourceKey: 'cvm_ipe',
            sourceName: 'CVM Dados Abertos (IPE)',
            status: 'OK',
            httpStatus: 200,
            itemsFetched: 1200,
            eventsMatched: 0,
            durationMs: 950,
            warningMessage: null,
            errorMessage: null,
            createdAt: '2026-12-20T12:30:05.000Z',
          },
          {
            id: 'log-4',
            runId: 'run-1',
            sourceKey: 'b3_fnet',
            sourceName: 'B3 Fundos.NET (FNET)',
            status: 'OK',
            httpStatus: 200,
            itemsFetched: 3,
            eventsMatched: 0,
            durationMs: 280,
            warningMessage: null,
            errorMessage: null,
            createdAt: '2026-12-20T12:30:06.000Z',
          },
        ],
      },
    ];

    render(
      <CorporateEventRunLogsDialog
        open
        onOpenChange={vi.fn()}
        language="en"
        isChecking={false}
        onCheckNow={vi.fn()}
      />,
    );

    expect(screen.getByText('Yahoo Finance Splits')).toBeInTheDocument();
    expect(screen.getByText('B3 Listed Supplement')).toBeInTheDocument();
    expect(screen.getByText('CVM Dados Abertos (IPE)')).toBeInTheDocument();
    expect(screen.getByText('B3 Fundos.NET (FNET)')).toBeInTheDocument();
    expect(screen.getByText(/gemini-3\.5-flash-lite/)).toBeInTheDocument();
  });
});

describe('CommentModal corporate event monitoring row', () => {
  it('shows interactive Follow toggle for 0-quantity watchlist stocks and persists on toggle', async () => {
    const user = userEvent.setup();
    const watchlistStock = makeInvestment({
      id: 'inv-watch',
      ticker: 'VALE3',
      position: { quantity: '0', averagePrice: '0' },
      targetBuyQuantity: null,
      monitorCorporateEvents: false,
    });

    render(
      <CommentModal
        open
        onOpenChange={vi.fn()}
        investmentId={watchlistStock.id}
        ticker={watchlistStock.ticker}
        sector={watchlistStock.sector}
        recommendation={null}
        investment={watchlistStock}
        activeInvestments={[watchlistStock]}
      />,
    );

    const toggle = screen.getByRole('checkbox', { name: /Follow corporate events/i });
    expect(toggle).not.toBeChecked();
    await user.click(toggle);
    expect(mockUpdateMonitoringMutate).toHaveBeenCalledWith(
      { id: 'inv-watch', monitorCorporateEvents: true },
      expect.any(Object),
    );
  });

  it('shows automatic monitoring badge for owned stocks and planned-buy stocks', () => {
    const ownedStock = makeInvestment({
      position: { quantity: '100', averagePrice: '40' },
    });

    const { rerender } = render(
      <CommentModal
        open
        onOpenChange={vi.fn()}
        investmentId={ownedStock.id}
        ticker={ownedStock.ticker}
        sector={ownedStock.sector}
        recommendation={null}
        investment={ownedStock}
        activeInvestments={[ownedStock]}
      />,
    );

    expect(screen.getByText('Auto-monitored (active position)')).toBeInTheDocument();

    const plannedBuyStock = makeInvestment({
      id: 'inv-plan',
      ticker: 'BBAS3',
      position: { quantity: '0', averagePrice: '0' },
      targetBuyQuantity: '50',
    });

    rerender(
      <CommentModal
        open
        onOpenChange={vi.fn()}
        investmentId={plannedBuyStock.id}
        ticker={plannedBuyStock.ticker}
        sector={plannedBuyStock.sector}
        recommendation={null}
        investment={plannedBuyStock}
        activeInvestments={[plannedBuyStock]}
      />,
    );

    expect(screen.getByText('Auto-monitored (planned buy)')).toBeInTheDocument();
  });
});
