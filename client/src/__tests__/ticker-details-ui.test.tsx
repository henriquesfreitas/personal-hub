import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  formatPercentValue,
  formatRatio,
  getMetricColorClass,
  profitColorClass,
} from '@/features/investments/ticker-details/fundamental-helpers';
import { AddCommentForm, CommentList } from '@/features/investments/ticker-details/CommentSection';
import { OrderHistory } from '@/features/investments/orders/OrderHistory';
import type { CommentItem } from '@/types/comment';
import type { OrderListItem } from '@/types/order';

const mocks = vi.hoisted(() => ({
  comments: [] as CommentItem[],
  commentsLoading: false,
  commentsError: false,
  createCommentMutate: vi.fn(),
  updateCommentMutate: vi.fn(),
  deleteCommentMutate: vi.fn(),
  orders: [] as OrderListItem[],
  ordersLoading: false,
  ordersError: false,
  deleteOrderMutate: vi.fn(),
  updateOrderMutate: vi.fn(),
}));

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock('@/hooks/useComments', () => ({
  useComments: () => ({
    data: mocks.comments,
    isLoading: mocks.commentsLoading,
    isError: mocks.commentsError,
    error: new Error('Comment load failed'),
  }),
  useCreateComment: () => ({ mutate: mocks.createCommentMutate, isPending: false }),
  useUpdateComment: () => ({ mutate: mocks.updateCommentMutate, isPending: false }),
  useDeleteComment: () => ({ mutate: mocks.deleteCommentMutate, isPending: false }),
}));

vi.mock('@/hooks/useOrders', () => ({
  useOrders: () => ({
    data: mocks.orders,
    isLoading: mocks.ordersLoading,
    isError: mocks.ordersError,
    error: new Error('Orders load failed'),
  }),
  useDeleteOrder: () => ({ mutate: mocks.deleteOrderMutate, isPending: false }),
  useUpdateOrder: () => ({ mutate: mocks.updateOrderMutate, isPending: false }),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  mocks.comments = [];
  mocks.commentsLoading = false;
  mocks.commentsError = false;
  mocks.orders = [];
  mocks.ordersLoading = false;
  mocks.ordersError = false;
});

describe('fundamental-helpers', () => {
  it('formats ratios and percentages safely and assigns color thresholds across all metrics', () => {
    expect(formatRatio(null)).toBe('—');
    expect(formatRatio(12.345)).toBe('12,35');
    expect(formatPercentValue(undefined)).toBe('—');
    expect(formatPercentValue(0.155)).toBe('15,5%');

    expect(getMetricColorClass('pl', null)).toBe('text-muted-foreground');
    expect(getMetricColorClass('pl', -5)).toBe('text-muted-foreground');
    expect(getMetricColorClass('pl', 8)).toContain('green');
    expect(getMetricColorClass('pl', 14)).toContain('lime');
    expect(getMetricColorClass('pl', 20)).toContain('yellow');
    expect(getMetricColorClass('pl', 30)).toContain('orange');
    expect(getMetricColorClass('pl', 50)).toContain('red');

    expect(getMetricColorClass('pvp', 0.8)).toContain('green');
    expect(getMetricColorClass('pvp', 1.5)).toContain('lime');
    expect(getMetricColorClass('pvp', 3)).toContain('yellow');
    expect(getMetricColorClass('pvp', 6)).toContain('orange');
    expect(getMetricColorClass('pvp', 10)).toContain('red');

    expect(getMetricColorClass('roe', 0)).toContain('red');
    expect(getMetricColorClass('roe', 0.03)).toContain('orange');
    expect(getMetricColorClass('roe', 0.08)).toContain('yellow');
    expect(getMetricColorClass('roe', 0.12)).toContain('lime');
    expect(getMetricColorClass('roe', 0.2)).toContain('green');

    expect(getMetricColorClass('netDebtToEbitda', 1.5)).toContain('green');
    expect(getMetricColorClass('netDebtToEbitda', 2.2)).toContain('lime');
    expect(getMetricColorClass('netDebtToEbitda', 3.0)).toContain('yellow');
    expect(getMetricColorClass('netDebtToEbitda', 3.8)).toContain('orange');
    expect(getMetricColorClass('netDebtToEbitda', 5.0)).toContain('red');

    expect(getMetricColorClass('dividendYield', 7)).toContain('green');
    expect(getMetricColorClass('dividendYield', 5)).toContain('lime');
    expect(getMetricColorClass('dividendYield', 3)).toContain('yellow');
    expect(getMetricColorClass('dividendYield', 1.5)).toContain('orange');
    expect(getMetricColorClass('dividendYield', 0.5)).toContain('red');

    expect(profitColorClass(null)).toBe('text-muted-foreground');
    expect(profitColorClass(10)).toContain('green');
    expect(profitColorClass(-5)).toContain('red');
    expect(profitColorClass(0)).toBe('text-foreground');
  });
});

describe('CommentSection', () => {
  it('submits new comments, edits existing comments, and deletes comments', async () => {
    const user = userEvent.setup();
    mocks.comments = [
      {
        id: 'c-1',
        investmentId: 'inv-1',
        content: '<strong>Thesis</strong><script>alert(1)</script>',
        createdAt: '2026-03-01T12:00:00Z',
        updatedAt: '2026-03-02T12:00:00Z',
      },
    ];

    render(
      <>
        <AddCommentForm investmentId="inv-1" />
        <CommentList investmentId="inv-1" />
      </>,
    );

    expect(screen.getByText('Thesis')).toBeInTheDocument();
    expect(screen.getByText('(edited)')).toBeInTheDocument();

    // Add comment
    await user.type(screen.getByLabelText('New comment'), 'Strong balance sheet');
    await user.click(screen.getByRole('button', { name: 'Add Comment' }));
    expect(mocks.createCommentMutate).toHaveBeenCalledWith(
      'Strong balance sheet',
      expect.any(Object),
    );

    // Edit comment
    await user.click(screen.getByRole('button', { name: 'Edit comment' }));
    const editBox = screen.getByLabelText('Edit comment');
    await user.clear(editBox);
    await user.type(editBox, 'Updated thesis');
    await user.click(screen.getByRole('button', { name: 'Save comment' }));
    expect(mocks.updateCommentMutate).toHaveBeenCalledWith(
      { commentId: 'c-1', content: 'Updated thesis' },
      expect.any(Object),
    );

    // Delete comment
    await user.click(screen.getByRole('button', { name: 'Cancel edit' }));
    await user.click(screen.getByRole('button', { name: 'Delete comment' }));
    expect(mocks.deleteCommentMutate).toHaveBeenCalledWith('c-1', expect.any(Object));
  });
});

describe('OrderHistory', () => {
  const stockMode = { isTreasury: false, isFixedIncome: false, isPrincipalFixedIncome: false };

  it('handles loading, error, empty states, and confirms order deletion', async () => {
    const user = userEvent.setup();

    mocks.ordersLoading = true;
    const { rerender } = render(<OrderHistory investmentId="inv-1" mode={stockMode} />);
    expect(screen.getByText(/Loading orders/i)).toBeInTheDocument();

    mocks.ordersLoading = false;
    mocks.ordersError = true;
    rerender(<OrderHistory investmentId="inv-1" mode={stockMode} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Orders load failed');

    mocks.ordersError = false;
    mocks.orders = [];
    rerender(<OrderHistory investmentId="inv-1" mode={stockMode} />);
    expect(screen.getByText('No orders recorded yet')).toBeInTheDocument();

    mocks.orders = [
      {
        id: 'ord-1',
        investmentId: 'inv-1',
        type: 'BUY',
        quantity: '100',
        price: '25.5',
        averagePriceAtSell: null,
        contractedRate: null,
        code: null,
        maturityDate: null,
        orderDate: '2026-01-15',
        createdAt: '2026-01-15T12:00:00Z',
        updatedAt: '2026-01-15T12:00:00Z',
      },
      {
        id: 'ord-2',
        investmentId: 'inv-1',
        type: 'SPLIT',
        quantity: '2',
        price: '0',
        averagePriceAtSell: null,
        contractedRate: null,
        code: null,
        maturityDate: null,
        orderDate: '2026-02-15',
        createdAt: '2026-02-15T12:00:00Z',
        updatedAt: '2026-02-15T12:00:00Z',
      },
    ];
    rerender(<OrderHistory investmentId="inv-1" mode={stockMode} />);
    expect(screen.getByText('×2')).toBeInTheDocument();

    const deleteButtons = screen.getAllByRole('button', { name: /delete order/i });
    await user.click(deleteButtons[0]!);
    expect(screen.getByText(/Delete this BUY order/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Confirm delete order' }));
    expect(mocks.deleteOrderMutate).toHaveBeenCalledWith('ord-1', expect.any(Object));
  });
});
