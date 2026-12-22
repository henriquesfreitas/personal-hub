import React from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { useArchiveInvestment } from '../hooks/useInvestments';
import type { InvestmentListItem } from '../types/investment';
import { getInvestmentDisplayName } from '../lib/investment-helpers';

interface ArchiveConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  investment: InvestmentListItem | null;
  onSuccess?: () => void;
}

/**
 * Confirmation dialog shown before archiving an investment.
 * Uses soft-delete — the investment and its full order history are preserved.
 */
export function ArchiveConfirmDialog({
  open,
  onOpenChange,
  investment,
  onSuccess,
}: ArchiveConfirmDialogProps): React.JSX.Element | null {
  const mutation = useArchiveInvestment();

  if (!investment) return null;

  const { id } = investment;
  const displayName = getInvestmentDisplayName(investment);

  function handleConfirm(): void {
    mutation.mutate(id, {
      onSuccess: () => {
        toast.success(`${displayName} has been archived`);
        onSuccess?.();
        onOpenChange(false);
      },
      onError: (error: Error) => {
        toast.error(error.message);
      },
    });
  }

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Archive ${displayName}?`}
      description={
        <>
          <strong>{displayName}</strong> will be removed from your active portfolio. Your full order
          history will be preserved and you can view this investment in the archive section at any
          time.
        </>
      }
      cancelLabel="Cancel"
      confirmLabel="Archive"
      pendingLabel="Archiving…"
      isPending={mutation.isPending}
      destructive
      onConfirm={handleConfirm}
    />
  );
}
