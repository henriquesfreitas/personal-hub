import React, { useState } from 'react';
import { ChevronDown, ChevronRight, ListOrdered } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { AppLanguage } from '@/i18n/language';
import { getInvestmentDisplayName } from '@/lib/investment-helpers';
import type { ArchivedInvestmentItem, InvestmentListItem } from '@/types/investment';
import { AddCommentForm, CommentList } from '@/features/investments/ticker-details/CommentSection';
import { CorporateEventsMonitoringRow } from '@/features/investments/ticker-details/InvestmentMetaEditors';
import { TickerInvestmentDetails } from '@/features/investments/ticker-details/TickerInvestmentDetails';
import { TickerOrderHistory } from '@/features/investments/ticker-details/TickerOrderHistory';

interface CommentModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  investmentId: string | null;
  ticker: string | null;
  sector: string | null;
  recommendation: number | null;
  investment?: InvestmentListItem | ArchivedInvestmentItem | null;
  activeInvestments?: InvestmentListItem[];
  onOpenOrders?: (investmentId: string) => void;
  pendingEventCount?: number;
  onOpenCorporateEvents?: (investmentId: string) => void;
  language?: AppLanguage;
}

/**
 * Ticker details & comments modal: corporate events opt-in, order history,
 * collapsible investment fundamentals/chart, and comment CRUD.
 */
export function CommentModal({
  open,
  onOpenChange,
  investmentId,
  ticker,
  sector,
  recommendation,
  investment = null,
  activeInvestments = [],
  onOpenOrders,
  pendingEventCount = 0,
  onOpenCorporateEvents,
  language = 'en',
}: CommentModalProps): React.JSX.Element | null {
  const [expandedDetailsKey, setExpandedDetailsKey] = useState<string | null>(null);

  if (!investmentId || !ticker) return null;

  const detailsKey = `${investmentId}-${String(open)}`;
  const showInvestmentDetails = expandedDetailsKey === detailsKey;
  const displayTitle = investment ? getInvestmentDisplayName(investment) : ticker;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[1100px]">
        <DialogHeader className="flex-row items-center justify-between space-y-0 pr-8">
          <DialogTitle>{displayTitle}</DialogTitle>
          {onOpenOrders && activeInvestments.some((item) => item.id === investmentId) && (
            <Button
              type="button"
              variant="link"
              size="sm"
              className="h-auto shrink-0 px-0"
              onClick={() => { onOpenOrders(investmentId); }}
            >
              <ListOrdered className="mr-1.5 h-4 w-4" />
              Open orders
            </Button>
          )}
        </DialogHeader>

        <div className="grid gap-5 py-2">
          {investment && investment.type === 'STOCK' && investment.archivedAt === null && (
            <CorporateEventsMonitoringRow
              investment={investment}
              pendingEventCount={pendingEventCount}
              onOpenCorporateEvents={onOpenCorporateEvents}
              language={language}
            />
          )}

          <TickerOrderHistory
            key={detailsKey}
            investmentId={investmentId}
            ticker={displayTitle}
          />
          {investment && (
            <section className="rounded-lg border">
              <Button
                type="button"
                variant="ghost"
                className="flex w-full justify-between px-3 py-3 text-left"
                aria-expanded={showInvestmentDetails}
                onClick={() => {
                  setExpandedDetailsKey((current) => (current === detailsKey ? null : detailsKey));
                }}
              >
                <span className="font-semibold">Investment Details</span>
                {showInvestmentDetails ? (
                  <ChevronDown className="h-4 w-4" />
                ) : (
                  <ChevronRight className="h-4 w-4" />
                )}
              </Button>
              {showInvestmentDetails && (
                <TickerInvestmentDetails
                  investment={investment}
                  activeInvestments={activeInvestments}
                  investmentId={investmentId}
                  sector={sector}
                  recommendation={recommendation}
                />
              )}
            </section>
          )}

          <AddCommentForm investmentId={investmentId} />

          <div className="grid gap-2">
            <h3 className="text-sm font-semibold">All Comments</h3>
            <CommentList investmentId={investmentId} />
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
