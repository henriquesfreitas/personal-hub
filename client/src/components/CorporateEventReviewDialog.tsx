import React, { useState } from 'react';
import { History, Loader2, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useCorporateEvents } from '@/hooks/useCorporateEvents';
import { corporateEventsCopy } from '@/i18n/corporate-events';
import type { AppLanguage } from '@/i18n/language';
import type { CorporateEventStatus } from '@/types/corporate-event';
import {
  computeApprovalPreview,
  type ApprovalPreviewInput,
  type ApprovalPreviewResult,
} from '@/features/corporate-events/approval-preview';
import { CorporateEventCard } from '@/features/corporate-events/CorporateEventCard';

export { computeApprovalPreview, type ApprovalPreviewInput, type ApprovalPreviewResult };

export interface CorporateEventReviewDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  language: AppLanguage;
  filterInvestmentId: string | null;
  onClearFilter: () => void;
  isChecking: boolean;
  onCheckNow: () => void;
  onOpenRunHistory: () => void;
}

export function CorporateEventReviewDialog({
  open,
  onOpenChange,
  language,
  filterInvestmentId,
  onClearFilter,
  isChecking,
  onCheckNow,
  onOpenRunHistory,
}: CorporateEventReviewDialogProps): React.JSX.Element {
  const [activeTab, setActiveTab] = useState<CorporateEventStatus>('PENDING');
  const copy = corporateEventsCopy[language];

  const { data, isLoading, isError, error } = useCorporateEvents(
    {
      status: activeTab,
      ...(filterInvestmentId ? { investmentId: filterInvestmentId } : {}),
    },
    open,
  );

  const items = data?.items ?? [];
  const counts = data?.counts ?? { pending: 0, approved: 0, dismissed: 0 };
  const filteredTicker = filterInvestmentId ? (items[0]?.investment.ticker ?? null) : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-[920px]">
        <DialogHeader>
          <div className="flex flex-wrap items-start justify-between gap-2 pr-8">
            <div>
              <DialogTitle>{copy.dialogTitle}</DialogTitle>
              <DialogDescription className="mt-1">{copy.dialogDescription}</DialogDescription>
            </div>
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isChecking}
                onClick={onCheckNow}
              >
                {isChecking ? (
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
                )}
                {isChecking ? copy.checking : copy.checkNow}
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={onOpenRunHistory}>
                <History className="mr-1.5 h-3.5 w-3.5" />
                {copy.runHistory}
              </Button>
            </div>
          </div>
        </DialogHeader>

        <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
          <div role="tablist" className="inline-flex rounded-lg bg-muted p-1">
            {(['PENDING', 'APPROVED', 'DISMISSED'] as const).map((status) => {
              const count =
                status === 'PENDING'
                  ? counts.pending
                  : status === 'APPROVED'
                    ? counts.approved
                    : counts.dismissed;
              const label =
                status === 'PENDING'
                  ? copy.tabs.pending
                  : status === 'APPROVED'
                    ? copy.tabs.approved
                    : copy.tabs.dismissed;
              const isSelected = activeTab === status;
              return (
                <button
                  key={status}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  onClick={() => {
                    setActiveTab(status);
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                    isSelected
                      ? 'bg-background text-foreground shadow-xs'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <span>{label}</span>
                  <span className="rounded-full bg-muted-foreground/15 px-1.5 py-0.5 text-[11px]">
                    {count}
                  </span>
                </button>
              );
            })}
          </div>

          {filterInvestmentId && (
            <div className="flex items-center gap-2 text-xs">
              <span className="rounded-full bg-primary/10 px-2.5 py-1 font-medium text-primary">
                {filteredTicker ? copy.filteredByTicker(filteredTicker) : copy.filteredByTicker('Ticker')}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={onClearFilter}
              >
                {copy.showAllTickers}
              </Button>
            </div>
          )}
        </div>

        <div className="grid gap-4 py-1">
          {isLoading ? (
            <div className="flex items-center justify-center py-10 text-sm text-muted-foreground">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              Loading…
            </div>
          ) : isError ? (
            <p className="py-6 text-center text-sm text-destructive" role="alert">
              {error.message}
            </p>
          ) : items.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">
              {activeTab === 'PENDING'
                ? copy.emptyTab.pending
                : activeTab === 'APPROVED'
                  ? copy.emptyTab.approved
                  : copy.emptyTab.dismissed}
            </p>
          ) : (
            items.map((event) => (
              <CorporateEventCard
                key={`${event.id}:${event.updatedAt}`}
                event={event}
                language={language}
              />
            ))
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
