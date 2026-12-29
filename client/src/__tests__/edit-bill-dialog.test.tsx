import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { EditBillDialog } from '@/components/EditBillDialog';
import type { Bill } from '@/types/bill';

const mockMutateAsync = vi.fn();

vi.mock('@/hooks/useBills', () => ({
  useEditBill: () => ({
    mutateAsync: mockMutateAsync,
    isPending: false,
  }),
}));

function makeBill(overrides: Partial<Bill> = {}): Bill {
  return {
    id: 'bill-1',
    amount: '150.00',
    type: 'INTERNET',
    detail: null,
    billDate: '2026-10-31',
    paidBy: 'HENRIQUE',
    responsibleBy: null,
    isPaid: true,
    createdAt: '2026-10-01T12:00:00.000Z',
    updatedAt: '2026-10-01T12:00:00.000Z',
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('EditBillDialog', () => {
  it('validates responsibility mismatch, saves valid edits, and closes dialog', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    mockMutateAsync.mockResolvedValueOnce({});

    render(
      <EditBillDialog
        bill={makeBill()}
        open={true}
        language="en"
        onOpenChange={onOpenChange}
      />,
    );

    // Selecting Henrique as responsible when Henrique also paid triggers validation error
    const responsibilitySelect = screen.getByLabelText(/Responsibility/i);
    await user.selectOptions(responsibilitySelect, 'HENRIQUE');
    await user.click(screen.getByRole('button', { name: /save changes/i }));
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(mockMutateAsync).not.toHaveBeenCalled();

    // Fix responsibility to AMANDA and update amount
    await user.selectOptions(responsibilitySelect, 'AMANDA');
    const amountInput = screen.getByLabelText(/Amount/i);
    await user.clear(amountInput);
    await user.type(amountInput, '200');
    await user.click(screen.getByRole('button', { name: /save changes/i }));

    expect(mockMutateAsync).toHaveBeenCalledWith({
      id: 'bill-1',
      data: expect.objectContaining({
        amount: 200,
        type: 'INTERNET',
        paidBy: 'HENRIQUE',
        responsibleBy: 'AMANDA',
        isPaid: true,
      }),
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('switches to RECEIVED type with details and surfaces API errors', async () => {
    const user = userEvent.setup();
    mockMutateAsync.mockRejectedValueOnce(new Error('Network error'));

    render(
      <EditBillDialog
        bill={makeBill({ billDate: '2026-10-15' })}
        open={true}
        language="en"
        onOpenChange={vi.fn()}
      />,
    );

    await user.selectOptions(screen.getByLabelText(/^Type$/i), 'RECEIVED');
    await user.type(screen.getByLabelText(/Details/i), 'Refund');
    await user.click(screen.getByRole('button', { name: /save changes/i }));

    expect(mockMutateAsync).toHaveBeenCalledWith({
      id: 'bill-1',
      data: expect.objectContaining({
        type: 'RECEIVED',
        detail: 'Refund',
        billDate: '2026-10-15',
        responsibleBy: null,
      }),
    });
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });
});
