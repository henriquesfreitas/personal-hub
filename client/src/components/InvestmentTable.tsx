import React from 'react';
import { useQueries } from '@tanstack/react-query';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { Table, TableBody, TableCell, TableHeader, TableRow } from '@/components/ui/table';
import { PortfolioPlanNotesDialog } from '@/components/PortfolioPlanNotesDialog';
import { PortfolioVariationDialog } from '@/components/PortfolioVariationDialog';
import { investmentsKeys } from '@/hooks/query-keys';
import type { AppLanguage } from '@/i18n/language';
import { calculateTotalInvested } from '@/lib/investment-calculator';
import { getInvestmentCurrentTotal } from '@/lib/investment-helpers';
import { calculateDailyPortfolioVariation } from '@/lib/portfolio-variation';
import { fetchInvestmentPriceHistory } from '@/services/investment-api-client';
import type { InvestmentListItem } from '@/types/investment';
import { CompactInvestmentRow, InvestmentRow } from '@/features/investments/table/InvestmentRow';
import {
  CompactTableHeaderRow,
  PortfolioPlanNotesButton,
  PortfolioPlanNotesTableRow,
  PortfolioVariationSummary,
  PortfolioVariationSummaryRow,
  TableHeaderRow,
} from '@/features/investments/table/InvestmentTableHeaders';
import { MobileInvestmentCard } from '@/features/investments/table/MobileInvestmentCard';
import { BuyPlanTable, SellPlanTable } from '@/features/investments/table/PlannedTradesTables';
import {
  compareInvestments,
  hasUsableDailyQuote,
  type SortKey,
  type SortState,
} from '@/features/investments/table/table-helpers';

export interface InvestmentTableProps {
  investments: InvestmentListItem[];
  isLoading: boolean;
  pricesLoading?: boolean;
  onAddOrder: (investment: InvestmentListItem) => void;
  onArchive: (investment: InvestmentListItem) => void;
  onTickerClick: (
    id: string,
    ticker: string,
    sector: string | null,
    recommendation: number | null,
  ) => void;
  watchlistOpen?: boolean;
  onToggleWatchlist?: () => void;
  pendingEventCountByInvestmentId?: ReadonlyMap<string, number>;
  onCorporateEventBadgeClick?: (investmentId: string) => void;
  language?: AppLanguage;
}

/**
 * Investment portfolio table orchestrating desktop table, mobile cards,
 * compact view, planned trade tables, and collapsible watchlist.
 */
export function InvestmentTable({
  investments,
  isLoading,
  pricesLoading = false,
  onAddOrder,
  onArchive,
  onTickerClick,
  watchlistOpen = false,
  onToggleWatchlist = () => undefined,
  pendingEventCountByInvestmentId,
  onCorporateEventBadgeClick,
  language = 'en',
}: InvestmentTableProps): React.JSX.Element {
  const [sort, setSort] = React.useState<SortState>({ key: null, direction: 'ascending' });
  const [variationDialogOpen, setVariationDialogOpen] = React.useState(false);
  const [portfolioNotesOpen, setPortfolioNotesOpen] = React.useState(false);
  const [mobileTableOpen, setMobileTableOpen] = React.useState(false);

  const stockHoldings = investments.filter(
    (investment) => investment.type === 'STOCK' && Number(investment.position.quantity) > 0,
  );
  const historyFallbackHoldings = stockHoldings.filter(
    (investment) => !hasUsableDailyQuote(investment),
  );
  const historyQueries = useQueries({
    queries: historyFallbackHoldings.map((investment) => ({
      queryKey: investmentsKeys.priceHistory(investment.id, '1Y'),
      queryFn: () => fetchInvestmentPriceHistory(investment.id, '1Y'),
      enabled: true,
      staleTime: 1000 * 60 * 5,
    })),
  });
  const historyByInvestmentId = new Map(
    historyFallbackHoldings.map((investment, index) => [
      investment.id,
      historyQueries[index]?.data,
    ]),
  );
  const dailyVariation = calculateDailyPortfolioVariation(
    stockHoldings.map((investment) => ({
      quantity: Number(investment.position.quantity),
      currentPrice: investment.quote?.currentPrice ?? null,
      dailyChangePercent: investment.quote?.dailyChangePercent ?? null,
      history: historyByInvestmentId.get(investment.id),
    })),
  );
  const historicalDate = historyQueries
    .flatMap((query) => query.data ?? [])
    .map((point) => point.date.slice(0, 10))
    .sort()
    .at(-1);
  const hasHistoricalData = (dailyVariation?.historicalHoldings ?? 0) > 0;
  const isPartialVariation =
    dailyVariation !== null && dailyVariation.includedHoldings < dailyVariation.totalHoldings;
  const variationLabel =
    dailyVariation && (hasHistoricalData || isPartialVariation)
      ? `Latest available variation${isPartialVariation ? ` (${String(dailyVariation.includedHoldings)}/${String(dailyVariation.totalHoldings)} stocks)` : ''}${historicalDate ? ` · ${new Date(`${historicalDate}T00:00:00.000Z`).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', timeZone: 'UTC' })}` : ''}`
      : 'Today’s portfolio variation';
  const historyLoading =
    dailyVariation === null && historyQueries.some((query) => query.isLoading);

  const portfolioCurrentTotal = investments.reduce<number>((acc, inv) => {
    const qty = parseFloat(inv.position.quantity);
    const avg = parseFloat(inv.position.averagePrice);
    const current = getInvestmentCurrentTotal(inv);
    return acc + (current !== null ? current : calculateTotalInvested(qty, avg));
  }, 0);

  const portfolioTotalInvested = investments.reduce((acc, inv) => {
    const qty = parseFloat(inv.position.quantity);
    const avg = parseFloat(inv.position.averagePrice);
    return acc + calculateTotalInvested(qty, avg);
  }, 0);

  function handleSort(key: SortKey): void {
    setSort((currentSort) => ({
      key,
      direction:
        currentSort.key === key && currentSort.direction === 'ascending'
          ? 'descending'
          : 'ascending',
    }));
  }

  const sortInvestments = (items: InvestmentListItem[]): InvestmentListItem[] =>
    sort.key === null
      ? items
      : [...items].sort((left, right) => compareInvestments(left, right, sort, portfolioCurrentTotal));

  if (isLoading) {
    return (
      <>
        <div className="hidden overflow-x-auto rounded-md border md:block">
          <Table className="w-full table-fixed [&_th]:px-0.5 [&_td]:px-0.5">
            <TableHeader>
              <TableHeaderRow sort={sort} onSort={handleSort} />
            </TableHeader>
            <TableBody>
              {Array.from({ length: 3 }).map((_, i) => (
                <TableRow key={i}>
                  {Array.from({ length: 17 }).map((_, j) => (
                    <TableCell key={j}>
                      <div className="h-4 w-full animate-pulse rounded bg-muted" />
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        <div className="grid gap-3 md:hidden" aria-label="Loading investments">
          {Array.from({ length: 3 }).map((_, index) => (
            <div key={index} className="grid gap-3 rounded-xl border bg-card p-4 shadow-sm">
              <div className="h-5 w-28 animate-pulse rounded bg-muted" />
              <div className="h-10 w-full animate-pulse rounded bg-muted" />
            </div>
          ))}
        </div>
      </>
    );
  }

  if (investments.length === 0) {
    return (
      <>
        <div className="mb-3 flex justify-end">
          <PortfolioPlanNotesButton onClick={() => { setPortfolioNotesOpen(true); }} />
        </div>
        <div className="hidden overflow-x-auto rounded-md border md:block">
          <Table className="w-full table-fixed [&_th]:px-0.5 [&_td]:px-0.5">
            <TableHeader>
              <TableHeaderRow sort={sort} onSort={handleSort} />
            </TableHeader>
            <TableBody>
              <TableRow>
                <TableCell colSpan={17} className="py-12 text-center text-muted-foreground">
                  No investments yet. Click "Add Investment" to get started.
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </div>
        <p className="py-10 text-center text-sm text-muted-foreground md:hidden">
          No investments yet. Click "Add Investment" to get started.
        </p>
        <PortfolioPlanNotesDialog open={portfolioNotesOpen} onOpenChange={setPortfolioNotesOpen} />
      </>
    );
  }

  const invested = sortInvestments(investments.filter((inv) => parseFloat(inv.position.quantity) > 0));
  const watchlist = sortInvestments(investments.filter((inv) => parseFloat(inv.position.quantity) === 0));

  return (
    <>
      <div className="hidden overflow-x-auto rounded-md border md:block">
        <Table className="w-full table-fixed [&_th]:px-0.5 [&_td]:px-0.5">
          <TableHeader>
            <PortfolioPlanNotesTableRow onClick={() => { setPortfolioNotesOpen(true); }} />
            {stockHoldings.length > 0 && (
              <PortfolioVariationSummaryRow
                variation={dailyVariation}
                label={variationLabel}
                isLoading={historyLoading}
                onClick={() => { setVariationDialogOpen(true); }}
              />
            )}
            <TableHeaderRow sort={sort} onSort={handleSort} />
          </TableHeader>
          <TableBody>
            {invested.map((investment) => (
              <InvestmentRow
                key={investment.id}
                investment={investment}
                pricesLoading={pricesLoading}
                portfolioCurrentTotal={portfolioCurrentTotal}
                portfolioTotalInvested={portfolioTotalInvested}
                onAddOrder={onAddOrder}
                onArchive={onArchive}
                onTickerClick={onTickerClick}
                pendingEventCount={pendingEventCountByInvestmentId?.get(investment.id) ?? 0}
                onCorporateEventBadgeClick={onCorporateEventBadgeClick}
                language={language}
              />
            ))}
          </TableBody>
        </Table>
      </div>

      <div className="md:hidden">
        <div className="mb-2 flex items-center justify-between gap-2">
          <PortfolioPlanNotesButton onClick={() => { setPortfolioNotesOpen(true); }} />
          <button
            type="button"
            className="text-sm font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:underline"
            aria-expanded={mobileTableOpen}
            aria-controls="mobile-investment-view"
            onClick={() => {
              setMobileTableOpen((open) => !open);
            }}
          >
            {mobileTableOpen ? 'Show as cards' : 'Show all tickers as table'}
          </button>
        </div>
        <div id="mobile-investment-view">
          {mobileTableOpen ? (
            <div className="overflow-x-auto rounded-md border">
              <Table className="min-w-[1250px] [&_th]:px-1 [&_td]:px-1">
                <TableHeader>
                  <CompactTableHeaderRow sort={sort} onSort={handleSort} />
                </TableHeader>
                <TableBody>
                  {[...invested, ...watchlist].map((investment) => (
                    <CompactInvestmentRow
                      key={investment.id}
                      investment={investment}
                      pricesLoading={pricesLoading}
                      portfolioCurrentTotal={portfolioCurrentTotal}
                      onTickerClick={onTickerClick}
                    />
                  ))}
                </TableBody>
              </Table>
            </div>
          ) : (
            <div className="grid gap-3">
              {stockHoldings.length > 0 && (
                <PortfolioVariationSummary
                  variation={dailyVariation}
                  label={variationLabel}
                  isLoading={historyLoading}
                  onClick={() => { setVariationDialogOpen(true); }}
                />
              )}
              {invested.map((investment) => (
                <MobileInvestmentCard
                  key={investment.id}
                  investment={investment}
                  pricesLoading={pricesLoading}
                  portfolioCurrentTotal={portfolioCurrentTotal}
                  portfolioTotalInvested={portfolioTotalInvested}
                  onAddOrder={onAddOrder}
                  onArchive={onArchive}
                  onTickerClick={onTickerClick}
                  pendingEventCount={pendingEventCountByInvestmentId?.get(investment.id) ?? 0}
                  onCorporateEventBadgeClick={onCorporateEventBadgeClick}
                  language={language}
                />
              ))}
            </div>
          )}
        </div>
      </div>

      <BuyPlanTable
        investments={investments}
        pricesLoading={pricesLoading}
        onTickerClick={onTickerClick}
      />
      <SellPlanTable
        investments={investments}
        pricesLoading={pricesLoading}
        onTickerClick={onTickerClick}
      />

      {watchlist.length > 0 && (
        <section id="watchlist" className="mt-6 scroll-mt-4">
          <div className="mb-2 flex items-center justify-between gap-3">
            <button
              type="button"
              className="flex items-center gap-1 text-left text-lg font-semibold hover:underline focus-visible:outline-none focus-visible:underline"
              aria-expanded={watchlistOpen}
              aria-controls="watchlist-investments"
              onClick={onToggleWatchlist}
            >
              {watchlistOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
              Watchlist ({watchlist.length})
            </button>
            <a href="#top" className="shrink-0 text-xs font-medium text-primary hover:underline">
              Back to top ↑
            </a>
          </div>
          {watchlistOpen && (
            <div id="watchlist-investments" className="hidden overflow-x-auto rounded-md border md:block">
              <Table className="w-full table-fixed [&_th]:px-0.5 [&_td]:px-0.5">
                <TableHeader>
                  <TableHeaderRow sort={sort} onSort={handleSort} />
                </TableHeader>
                <TableBody>
                  {watchlist.map((investment) => (
                    <InvestmentRow
                      key={investment.id}
                      investment={investment}
                      pricesLoading={pricesLoading}
                      portfolioCurrentTotal={portfolioCurrentTotal}
                      portfolioTotalInvested={portfolioTotalInvested}
                      onAddOrder={onAddOrder}
                      onArchive={onArchive}
                      onTickerClick={onTickerClick}
                      pendingEventCount={pendingEventCountByInvestmentId?.get(investment.id) ?? 0}
                      onCorporateEventBadgeClick={onCorporateEventBadgeClick}
                      language={language}
                    />
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
          {watchlistOpen && (
            <div id="watchlist-investments-mobile" className="grid gap-3 md:hidden">
              {watchlist.map((investment) => (
                <MobileInvestmentCard
                  key={investment.id}
                  investment={investment}
                  pricesLoading={pricesLoading}
                  portfolioCurrentTotal={portfolioCurrentTotal}
                  portfolioTotalInvested={portfolioTotalInvested}
                  onAddOrder={onAddOrder}
                  onArchive={onArchive}
                  onTickerClick={onTickerClick}
                  pendingEventCount={pendingEventCountByInvestmentId?.get(investment.id) ?? 0}
                  onCorporateEventBadgeClick={onCorporateEventBadgeClick}
                  language={language}
                />
              ))}
            </div>
          )}
        </section>
      )}

      <PortfolioVariationDialog
        open={variationDialogOpen}
        onOpenChange={setVariationDialogOpen}
        investments={investments}
      />
      <PortfolioPlanNotesDialog open={portfolioNotesOpen} onOpenChange={setPortfolioNotesOpen} />
    </>
  );
}
