import React from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { EditablePriceCell } from '@/components/EditablePriceCell';
import { ArchiveSection } from '@/components/ArchiveSection';
import { HomePage } from '@/pages/HomePage';
import type { ArchivedInvestmentItem, InvestmentListItem } from '@/types/investment';
import type { OrderListItem } from '@/types/order';

const mocks = vi.hoisted(() => ({
  activeInvestments: [] as InvestmentListItem[],
  activeLoading: false,
  activeError: false,
  refetchActive: vi.fn(),
  archivedInvestments: [] as ArchivedInvestmentItem[],
  archivedLoading: false,
  ordersByInvestment: {} as Record<string, { data?: OrderListItem[]; isLoading?: boolean; isError?: boolean }>,
  triggerCheckMutate: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('sonner', () => ({
  toast: {
    success: mocks.toastSuccess,
    error: mocks.toastError,
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

vi.mock('@/contexts/auth-context', () => ({
  useAuth: () => ({
    isAuthenticated: true,
    isLoading: false,
    admin: {
      id: 'admin-1',
      username: 'admin_finance',
      permissions: ['INVESTMENTS', 'BILLS_CONTROL', 'BUDGET', 'ADMIN', 'CONCURSOS', 'PROMOTIONS'],
    },
    login: vi.fn(),
    logout: vi.fn(),
  }),
}));

vi.mock('@/contexts/theme-context', () => ({
  useTheme: () => ({ theme: 'light', resolvedTheme: 'light', setTheme: vi.fn(), toggleTheme: vi.fn() }),
}));

vi.mock('@/hooks/useInvestments', () => ({
  useActiveInvestments: () => ({
    data: mocks.activeInvestments,
    isLoading: mocks.activeLoading,
    isError: mocks.activeError,
    refetch: mocks.refetchActive,
    pricesLoading: false,
  }),
  useArchivedInvestments: () => ({
    data: mocks.archivedInvestments,
    isLoading: mocks.archivedLoading,
  }),
  useCreateInvestment: () => ({ mutate: vi.fn(), isPending: false }),
  useArchiveInvestment: () => ({ mutate: vi.fn(), isPending: false }),
  useTreasuryProducts: () => ({ data: [], isLoading: false }),
  useUpdateTargetPrices: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateCurrentValue: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateInvestmentSector: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateInvestmentRecommendation: () => ({ mutate: vi.fn(), isPending: false }),
  useInvestmentPriceHistory: () => ({ data: [], isLoading: false, isError: false }),
  useUpdateCorporateEventMonitoring: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock('@/hooks/useOrders', () => ({
  useOrders: (id: string) =>
    mocks.ordersByInvestment[id] ?? { data: [], isLoading: false, isError: false },
  useAllOrders: () => ({ data: [], isLoading: false, isError: false }),
  useCreateOrder: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateOrder: () => ({ mutate: vi.fn(), isPending: false }),
  useDeleteOrder: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock('@/hooks/useComments', () => ({
  useComments: () => ({ data: [], isLoading: false, isError: false }),
  useLatestCommentDates: () => ({ data: {}, isLoading: false, isError: false }),
  useCreateComment: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateComment: () => ({ mutate: vi.fn(), isPending: false }),
  useDeleteComment: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock('@/hooks/usePortfolioComments', () => ({
  usePortfolioComments: () => ({ data: [], isLoading: false, isError: false, refetch: vi.fn() }),
  useCreatePortfolioComment: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdatePortfolioComment: () => ({ mutate: vi.fn(), isPending: false }),
  useDeletePortfolioComment: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock('@/hooks/useCorporateEvents', () => ({
  useCorporateEvents: () => ({
    data: { items: [], pendingCount: 0, counts: { pending: 0, approved: 0, dismissed: 0 }, activeRun: null },
    isLoading: false,
    isError: false,
    error: null,
  }),
  useTriggerCorporateEventCheck: () => ({ mutate: mocks.triggerCheckMutate, isPending: false }),
  useApproveCorporateEvent: () => ({ mutate: vi.fn(), isPending: false }),
  useDismissCorporateEvent: () => ({ mutate: vi.fn(), isPending: false }),
  useReopenCorporateEvent: () => ({ mutate: vi.fn(), isPending: false }),
  useCorporateEventRuns: () => ({ data: { runs: [] }, isLoading: false, isError: false, error: null }),
}));

vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>();
  return {
    ...actual,
    useQueries: () => [],
  };
});

function makeInvestment(overrides: Partial<InvestmentListItem> = {}): InvestmentListItem {
  return {
    id: 'inv-1',
    ticker: 'ITUB3',
    type: 'STOCK',
    sector: 'Bancos',
    archivedAt: null,
    targetSellPrice: '35',
    targetBuyPrice: '25',
    targetBuyQuantity: '10',
    targetSellQuantity: null,
    recommendation: 4,
    currentValue: null,
    treasuryProductId: null,
    treasuryProductName: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    position: { quantity: '100', averagePrice: '28' },
    quote: { currentPrice: 30, dailyChangePercent: 1.5 },
    ...overrides,
  };
}

function makeArchived(overrides: Partial<ArchivedInvestmentItem> = {}): ArchivedInvestmentItem {
  return {
    id: 'arch-1',
    ticker: 'VALE3',
    type: 'STOCK',
    sector: 'Mineração',
    archivedAt: '2026-06-15T12:00:00.000Z',
    targetSellPrice: null,
    targetBuyPrice: null,
    targetBuyQuantity: null,
    targetSellQuantity: null,
    recommendation: 3,
    currentValue: null,
    treasuryProductId: null,
    treasuryProductName: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-06-15T12:00:00.000Z',
    position: { quantity: '50', averagePrice: '62' },
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  mocks.activeInvestments = [];
  mocks.activeLoading = false;
  mocks.activeError = false;
  mocks.archivedInvestments = [];
  mocks.archivedLoading = false;
  mocks.ordersByInvestment = {};
});

describe('EditablePriceCell', () => {
  it('enters edit mode, saves valid numeric values on Enter, clears to null when emptied, and cancels on Escape', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    render(<EditablePriceCell value={35.5} onSave={onSave} ariaLabel="Edit target sell" />);

    const btn = screen.getByRole('button', { name: 'Edit target sell' });
    expect(btn.textContent).toContain('35,50');
    await user.click(btn);

    const input = screen.getByRole('spinbutton', { name: 'Edit target sell' });
    await user.clear(input);
    await user.type(input, '42.25{Enter}');
    expect(onSave).toHaveBeenCalledWith(42.25);

    // Clear value -> null
    await user.click(screen.getByRole('button', { name: 'Edit target sell' }));
    const input2 = screen.getByRole('spinbutton', { name: 'Edit target sell' });
    await user.clear(input2);
    await user.tab();
    expect(onSave).toHaveBeenCalledWith(null);

    // Escape cancels without calling onSave
    onSave.mockClear();
    await user.click(screen.getByRole('button', { name: 'Edit target sell' }));
    await user.keyboard('{Escape}');
    expect(onSave).not.toHaveBeenCalled();
  });

  it('ignores zero or negative numbers and displays dash when value is null', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    render(<EditablePriceCell value={null} onSave={onSave} ariaLabel="Edit buy target" />);

    const btn = screen.getByRole('button', { name: 'Edit buy target' });
    expect(btn.textContent).toBe('—');
    await user.click(btn);

    const input = screen.getByRole('spinbutton', { name: 'Edit buy target' });
    await user.type(input, '0{Enter}');
    expect(onSave).not.toHaveBeenCalled();
  });
});

describe('ArchiveSection', () => {
  it('renders loading, empty, and expandable archived rows with order history', async () => {
    const user = userEvent.setup();
    const onTickerClick = vi.fn();

    mocks.archivedLoading = true;
    const { rerender } = render(<ArchiveSection onTickerClick={onTickerClick} />);
    expect(screen.getByText('Archived Investments')).toBeInTheDocument();

    mocks.archivedLoading = false;
    mocks.archivedInvestments = [];
    rerender(<ArchiveSection onTickerClick={onTickerClick} />);
    expect(screen.getByText('No archived investments')).toBeInTheDocument();

    mocks.archivedInvestments = [makeArchived()];
    mocks.ordersByInvestment = {
      'arch-1': {
        data: [
          {
            id: 'ord-1',
            investmentId: 'arch-1',
            type: 'BUY',
            quantity: '50',
            price: '62',
            averagePriceAtSell: null,
            contractedRate: null,
            code: null,
            maturityDate: null,
            orderDate: '2026-02-01',
            createdAt: '2026-02-01T12:00:00Z',
            updatedAt: '2026-02-01T12:00:00Z',
          },
        ],
        isLoading: false,
        isError: false,
      },
    };
    rerender(<ArchiveSection onTickerClick={onTickerClick} />);

    await user.click(screen.getByRole('button', { name: 'View comments for VALE3' }));
    expect(onTickerClick).toHaveBeenCalledWith('arch-1', 'VALE3', 'Mineração', 3);

    await user.click(screen.getByRole('button', { name: 'Expand VALE3' }));
    expect(screen.getByText('BUY')).toBeInTheDocument();
  });
});

describe('HomePage', () => {
  it('renders active investments, opens archive confirmation, and supports retrying on error', async () => {
    const user = userEvent.setup();
    mocks.activeError = true;

    const { rerender } = render(
      <MemoryRouter>
        <HomePage />
      </MemoryRouter>,
    );
    expect(screen.getByText(/Unable to load investments/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /retry/i }));
    expect(mocks.refetchActive).toHaveBeenCalledTimes(1);

    mocks.activeError = false;
    mocks.activeInvestments = [makeInvestment()];
    rerender(
      <MemoryRouter>
        <HomePage />
      </MemoryRouter>,
    );

    const archiveButtons = screen.getAllByRole('button', { name: /Archive ITUB3/i });
    await user.click(archiveButtons[0]!);
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  });
});
