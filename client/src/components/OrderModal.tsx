import React from 'react';
import { MessageCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { getInvestmentDisplayName, isPrincipalBasedFixedIncome } from '@/lib/investment-helpers';
import type { InvestmentListItem } from '@/types/investment';
import type { OrderAssetMode } from '@/features/investments/orders/order-form-helpers';
import { OrderForm } from '@/features/investments/orders/OrderForm';
import { OrderHistory } from '@/features/investments/orders/OrderHistory';

interface OrderModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  investment: InvestmentListItem | null;
  onOpenTicker: (investment: InvestmentListItem) => void;
}

/**
 * Modal for adding orders and viewing/editing order history for a specific investment.
 */
export function OrderModal({
  open,
  onOpenChange,
  investment,
  onOpenTicker,
}: OrderModalProps): React.JSX.Element | null {
  if (!investment) return null;

  const isTreasury = investment.type === 'TREASURY';
  const isFixedIncome = investment.type === 'FIXED_INCOME';
  const isPrincipalFixedIncome = isPrincipalBasedFixedIncome(investment);
  const mode: OrderAssetMode = {
    isTreasury,
    isFixedIncome,
    isPrincipalFixedIncome,
    isDebenture: isFixedIncome && !isPrincipalFixedIncome,
  };
  const displayName = getInvestmentDisplayName(investment);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[calc(100vw-1rem)] max-w-[860px] overflow-x-hidden p-4 sm:w-full sm:p-6">
        <DialogHeader className="flex-row items-center justify-between space-y-0 pr-8">
          <DialogTitle className="truncate">{displayName}</DialogTitle>
          <Button
            type="button"
            variant="link"
            size="sm"
            className="h-auto shrink-0 px-0"
            onClick={() => { onOpenTicker(investment); }}
          >
            <MessageCircle className="mr-1.5 h-4 w-4" />
            Open ticker
          </Button>
        </DialogHeader>

        <div className="grid gap-6 py-2">
          <OrderForm
            key={investment.id}
            investmentId={investment.id}
            mode={mode}
            onSuccess={() => {
              // History auto-refreshes via query invalidation in useCreateOrder
            }}
          />

          <div className="grid gap-2">
            <h3 className="text-sm font-semibold">Order History</h3>
            <OrderHistory investmentId={investment.id} mode={mode} />
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
