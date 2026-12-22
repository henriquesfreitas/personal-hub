import React from 'react';
import { Archive, BellRing, PlusCircle } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { TableCell, TableRow } from '@/components/ui/table';
import { EditablePriceCell } from '@/components/EditablePriceCell';
import { useLatestCommentDates } from '@/hooks/useComments';
import { useUpdateCurrentValue, useUpdateTargetPrices } from '@/hooks/useInvestments';
import { corporateEventsCopy } from '@/i18n/corporate-events';
import type { AppLanguage } from '@/i18n/language';
import { formatCurrency, formatPercent } from '@/lib/format';
import {
  calculatePortfolioWeight,
  calculatePortfolioWeightByInvested,
  calculateProfit,
  calculateTotalInvested,
  calculateTotalVariation,
} from '@/lib/investment-calculator';
import {
  getInvestmentCurrentTotal,
  getInvestmentDisplayName,
  getInvestmentUnitPrice,
  isManualPriceAsset,
  isPrincipalBasedFixedIncome,
} from '@/lib/investment-helpers';
import { getRecommendationColorClass } from '@/lib/recommendation';
import { formatQuantity } from '@/lib/utils';
import type { InvestmentListItem } from '@/types/investment';
import {
  formatCompactQuantity,
  formatPortfolioPercent,
  hasNoOrders,
  profitColorClass,
} from './table-helpers';

export interface InvestmentRowProps {
  investment: InvestmentListItem;
  pricesLoading?: boolean;
  portfolioCurrentTotal: number;
  portfolioTotalInvested: number;
  onAddOrder: (investment: InvestmentListItem) => void;
  onArchive: (investment: InvestmentListItem) => void;
  onTickerClick: (
    id: string,
    ticker: string,
    sector: string | null,
    recommendation: number | null,
  ) => void;
  pendingEventCount?: number;
  onCorporateEventBadgeClick?: ((investmentId: string) => void) | undefined;
  language?: AppLanguage;
}

export function InvestmentRow({
  investment,
  pricesLoading = false,
  portfolioCurrentTotal,
  portfolioTotalInvested,
  onAddOrder,
  onArchive,
  onTickerClick,
  pendingEventCount = 0,
  onCorporateEventBadgeClick,
  language = 'en',
}: InvestmentRowProps): React.JSX.Element {
  const { mutate: saveTargetPrices, isPending: isSavingTargets } = useUpdateTargetPrices();
  const { mutate: saveCurrentValue, isPending: isSavingCurrentValue } = useUpdateCurrentValue();

  const isManual = isManualPriceAsset(investment);
  const isPrincipal = isPrincipalBasedFixedIncome(investment);
  const quoteIsLoading = pricesLoading && !isManual && investment.quote === null;

  const quantity = parseFloat(investment.position.quantity);
  const averagePrice = parseFloat(investment.position.averagePrice);
  const currentPrice = getInvestmentUnitPrice(investment);
  const dailyChangePercent = investment.quote?.dailyChangePercent ?? null;

  const targetSellPrice =
    investment.targetSellPrice !== null ? parseFloat(investment.targetSellPrice) : null;
  const targetBuyPrice =
    investment.targetBuyPrice !== null ? parseFloat(investment.targetBuyPrice) : null;
  const targetBuyQuantity =
    investment.targetBuyQuantity != null ? parseFloat(investment.targetBuyQuantity) : null;
  const targetSellQuantity =
    investment.targetSellQuantity != null ? parseFloat(investment.targetSellQuantity) : null;

  const sellTargetClass =
    currentPrice !== null && targetSellPrice !== null && currentPrice >= targetSellPrice
      ? 'text-green-600 dark:text-green-400'
      : '';
  const buyTargetClass =
    currentPrice !== null && targetBuyPrice !== null && currentPrice <= targetBuyPrice
      ? 'text-green-600 dark:text-green-400'
      : '';

  const noOrders = hasNoOrders(investment);
  const totalInvested = noOrders ? 0 : calculateTotalInvested(quantity, averagePrice);
  const currentTotal = noOrders ? 0 : getInvestmentCurrentTotal(investment);
  const profit = noOrders ? 0 : calculateProfit(currentTotal, totalInvested);
  const totalVariation = noOrders ? 0 : calculateTotalVariation(profit, totalInvested);
  const positionValueForWeight = noOrders
    ? 0
    : currentTotal !== null
      ? currentTotal
      : totalInvested;
  const portfolioWeight = noOrders
    ? null
    : calculatePortfolioWeight(positionValueForWeight, portfolioCurrentTotal);
  const portfolioWeightByInvested = noOrders
    ? null
    : calculatePortfolioWeightByInvested(totalInvested, portfolioTotalInvested);
  const portfolioWeightTooltip =
    portfolioWeightByInvested !== null
      ? `By invested: ${formatPortfolioPercent(portfolioWeightByInvested)}`
      : 'By invested: N/A';
  const displayLabel = getInvestmentDisplayName(investment);

  function saveTarget(
    field: 'targetSellPrice' | 'targetBuyPrice' | 'targetBuyQuantity' | 'targetSellQuantity',
    label: string,
    value: number | null,
  ): void {
    saveTargetPrices(
      { id: investment.id, [field]: value },
      { onError: () => toast.error(`Failed to save ${label} for ${displayLabel}`) },
    );
  }

  function handleCurrentValueSave(value: number | null): void {
    saveCurrentValue(
      { id: investment.id, currentValue: value },
      { onError: () => toast.error(`Failed to save Current Value for ${displayLabel}`) },
    );
  }

  return (
    <TableRow>
      <TableCell className="font-medium">
        <div className="flex flex-wrap items-center gap-1">
          <button
            onClick={() => { onTickerClick(investment.id, investment.ticker, investment.sector, investment.recommendation); }}
            aria-label={`View comments for ${displayLabel}`}
            className={`cursor-pointer text-left underline-offset-2 hover:underline focus-visible:outline-none focus-visible:underline ${getRecommendationColorClass(investment.recommendation)}`}
          >
            {displayLabel}
          </button>
          {pendingEventCount > 0 && onCorporateEventBadgeClick && (
            <button
              type="button"
              onClick={() => { onCorporateEventBadgeClick(investment.id); }}
              title={corporateEventsCopy[language].monitoring.rowBadgeTitle(pendingEventCount)}
              aria-label={`${displayLabel}: ${corporateEventsCopy[language].monitoring.rowBadgeTitle(pendingEventCount)}`}
              className="inline-flex items-center gap-0.5 rounded-full bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-800 hover:bg-amber-500/30 dark:text-amber-300"
            >
              <BellRing className="h-2.5 w-2.5" aria-hidden="true" />
              <span>{pendingEventCount}</span>
            </button>
          )}
        </div>
      </TableCell>
      <TableCell>
        {investment.sector ? (
          <span className="inline-block max-w-32 truncate align-bottom" title={investment.sector}>
            {investment.sector}
          </span>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </TableCell>
      <TableCell className="text-right">
        {noOrders || isPrincipal ? (
          <span className="text-muted-foreground">—</span>
        ) : (
          <span title={formatQuantity(quantity)}>{formatCompactQuantity(quantity)}</span>
        )}
      </TableCell>
      <TableCell className="text-right">
        {noOrders || isManual ? (
          <span className="text-muted-foreground">—</span>
        ) : (
          formatCurrency(averagePrice, 'pt')
        )}
      </TableCell>
      <TableCell className="text-right">
        {isPrincipal ? (
          <span className="text-muted-foreground">—</span>
        ) : isManual ? (
          <EditablePriceCell
            value={investment.currentValue !== null ? parseFloat(investment.currentValue) : null}
            onSave={handleCurrentValueSave}
            isPending={isSavingCurrentValue}
            ariaLabel={`Edit Current Value for ${displayLabel}`}
          />
        ) : quoteIsLoading ? (
          <span className="animate-pulse text-muted-foreground">Loading…</span>
        ) : currentPrice !== null ? (
          formatCurrency(currentPrice, 'pt')
        ) : (
          <span className="text-muted-foreground">N/A</span>
        )}
      </TableCell>
      <TableCell
        className={`text-right ${!isManual && !noOrders && dailyChangePercent !== null ? profitColorClass(dailyChangePercent) : 'text-muted-foreground'}`}
      >
        {isManual || noOrders ? (
          '—'
        ) : quoteIsLoading ? (
          <span className="animate-pulse text-muted-foreground">Loading…</span>
        ) : dailyChangePercent !== null ? (
          formatPercent(dailyChangePercent)
        ) : (
          'N/A'
        )}
      </TableCell>
      <TableCell className={`text-right ${sellTargetClass}`}>
        <EditablePriceCell
          value={targetSellPrice}
          onSave={(value) => { saveTarget('targetSellPrice', 'Target Sell', value); }}
          isPending={isSavingTargets}
          className={sellTargetClass}
          ariaLabel={`Edit Target Sell price for ${displayLabel}`}
        />
      </TableCell>
      <TableCell className={`text-right ${buyTargetClass}`}>
        <EditablePriceCell
          value={targetBuyPrice}
          onSave={(value) => { saveTarget('targetBuyPrice', 'Target Buy', value); }}
          isPending={isSavingTargets}
          className={buyTargetClass}
          ariaLabel={`Edit Target Buy price for ${displayLabel}`}
        />
      </TableCell>
      <TableCell className="text-right">
        <EditablePriceCell
          value={targetBuyQuantity}
          onSave={(value) => { saveTarget('targetBuyQuantity', 'Target Buy Quantity', value); }}
          isPending={isSavingTargets}
          formatValue={formatQuantity}
          step="0.00000001"
          title="Click to set intended buy quantity"
          ariaLabel={`Edit Target Buy Quantity for ${displayLabel}`}
        />
      </TableCell>
      <TableCell className="text-right">
        <EditablePriceCell
          value={targetSellQuantity}
          onSave={(value) => { saveTarget('targetSellQuantity', 'Target Sell Quantity', value); }}
          isPending={isSavingTargets}
          formatValue={formatQuantity}
          step="0.00000001"
          title="Click to set intended sell quantity"
          ariaLabel={`Edit Target Sell Quantity for ${displayLabel}`}
        />
      </TableCell>
      <TableCell className="text-right">
        {noOrders ? <span className="text-muted-foreground">—</span> : formatCurrency(totalInvested, 'pt')}
      </TableCell>
      <TableCell className="text-right">
        {noOrders ? (
          <span className="text-muted-foreground">—</span>
        ) : isPrincipal ? (
          <EditablePriceCell
            value={investment.currentValue !== null ? parseFloat(investment.currentValue) : null}
            onSave={handleCurrentValueSave}
            isPending={isSavingCurrentValue}
            ariaLabel={`Edit Current Total for ${displayLabel}`}
          />
        ) : quoteIsLoading ? (
          <span className="animate-pulse text-muted-foreground">Loading…</span>
        ) : currentTotal !== null ? (
          formatCurrency(currentTotal, 'pt')
        ) : (
          <span className="text-muted-foreground">N/A</span>
        )}
      </TableCell>
      <TableCell className={`text-right ${noOrders ? 'text-muted-foreground' : profitColorClass(profit)}`}>
        {noOrders ? (
          '—'
        ) : quoteIsLoading ? (
          <span className="animate-pulse text-muted-foreground">Loading…</span>
        ) : profit !== null ? (
          formatCurrency(profit, 'pt')
        ) : (
          <span className="text-muted-foreground">N/A</span>
        )}
      </TableCell>
      <TableCell className={`text-right ${noOrders ? 'text-muted-foreground' : profitColorClass(totalVariation)}`}>
        {noOrders ? (
          '—'
        ) : quoteIsLoading ? (
          <span className="animate-pulse text-muted-foreground">Loading…</span>
        ) : totalVariation !== null ? (
          formatPercent(totalVariation)
        ) : (
          <span className="text-muted-foreground">N/A</span>
        )}
      </TableCell>
      <TableCell className="text-right">
        {noOrders ? (
          <span className="text-muted-foreground">—</span>
        ) : quoteIsLoading ? (
          <span className="animate-pulse text-muted-foreground">Loading…</span>
        ) : portfolioWeight !== null ? (
          <span
            title={portfolioWeightTooltip}
            className="cursor-help underline decoration-dotted underline-offset-2"
          >
            {formatPortfolioPercent(portfolioWeight)}
          </span>
        ) : (
          <span className="text-muted-foreground">N/A</span>
        )}
      </TableCell>
      <TableCell className="text-right">
        <LatestCommentDate investmentId={investment.id} />
      </TableCell>
      <TableCell className="text-right">
        <div className="flex justify-end gap-1">
          <Button
            variant="ghost"
            size="sm"
            className="h-5 w-5 p-0"
            onClick={() => { onAddOrder(investment); }}
            aria-label={`Add order for ${displayLabel}`}
          >
            <PlusCircle className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-5 w-5 p-0 text-destructive hover:text-destructive"
            onClick={() => { onArchive(investment); }}
            aria-label={`Archive ${displayLabel}`}
          >
            <Archive className="h-3.5 w-3.5" />
          </Button>
        </div>
      </TableCell>
    </TableRow>
  );
}

export function CompactInvestmentRow({
  investment,
  pricesLoading = false,
  portfolioCurrentTotal,
  onTickerClick,
}: Pick<InvestmentRowProps, 'investment' | 'pricesLoading' | 'portfolioCurrentTotal' | 'onTickerClick'>): React.JSX.Element {
  const { mutate: saveTargetPrices, isPending: isSavingTargets } = useUpdateTargetPrices();
  const isManual = isManualPriceAsset(investment);
  const isPrincipal = isPrincipalBasedFixedIncome(investment);
  const noOrders = hasNoOrders(investment);
  const quoteIsLoading = pricesLoading && !isManual && investment.quote === null;
  const quantity = parseFloat(investment.position.quantity);
  const averagePrice = parseFloat(investment.position.averagePrice);
  const currentPrice = getInvestmentUnitPrice(investment);
  const dailyChangePercent = investment.quote?.dailyChangePercent ?? null;
  const totalInvested = noOrders ? 0 : calculateTotalInvested(quantity, averagePrice);
  const currentTotal = noOrders ? 0 : getInvestmentCurrentTotal(investment);
  const profit = noOrders ? 0 : calculateProfit(currentTotal, totalInvested);
  const totalVariation = noOrders ? 0 : calculateTotalVariation(profit, totalInvested);
  const positionValueForWeight = noOrders
    ? 0
    : currentTotal !== null
      ? currentTotal
      : totalInvested;
  const portfolioWeight = noOrders
    ? null
    : calculatePortfolioWeight(positionValueForWeight, portfolioCurrentTotal);
  const displayLabel = getInvestmentDisplayName(investment);

  function saveTarget(field: 'targetBuyQuantity' | 'targetSellQuantity', value: number | null): void {
    saveTargetPrices(
      { id: investment.id, [field]: value },
      { onError: () => toast.error(`Failed to save ${field} for ${displayLabel}`) },
    );
  }

  return (
    <TableRow>
      <TableCell className="sticky left-0 z-10 bg-card font-medium shadow-[2px_0_3px_-2px_hsl(var(--border))]">
        <button
          type="button"
          onClick={() => {
            onTickerClick(investment.id, investment.ticker, investment.sector, investment.recommendation);
          }}
          aria-label={`View comments for ${displayLabel}`}
          className={`cursor-pointer text-left underline-offset-2 hover:underline focus-visible:outline-none focus-visible:underline ${getRecommendationColorClass(investment.recommendation)}`}
        >
          {displayLabel}
        </button>
      </TableCell>
      <TableCell>{investment.sector ?? <span className="text-muted-foreground">—</span>}</TableCell>
      <TableCell className="text-right">
        {noOrders || isPrincipal ? (
          <span className="text-muted-foreground">—</span>
        ) : (
          <span title={formatQuantity(quantity)}>{formatCompactQuantity(quantity)}</span>
        )}
      </TableCell>
      <TableCell className="text-right">
        <EditablePriceCell
          value={investment.targetBuyQuantity !== null ? Number(investment.targetBuyQuantity) : null}
          onSave={(value) => { saveTarget('targetBuyQuantity', value); }}
          isPending={isSavingTargets}
          formatValue={formatQuantity}
          step="0.00000001"
          ariaLabel={`Edit Target Buy Quantity for ${displayLabel}`}
        />
      </TableCell>
      <TableCell className="text-right">
        <EditablePriceCell
          value={investment.targetSellQuantity !== null ? Number(investment.targetSellQuantity) : null}
          onSave={(value) => { saveTarget('targetSellQuantity', value); }}
          isPending={isSavingTargets}
          formatValue={formatQuantity}
          step="0.00000001"
          ariaLabel={`Edit Target Sell Quantity for ${displayLabel}`}
        />
      </TableCell>
      <TableCell className="text-right">
        {noOrders || isManual ? <span className="text-muted-foreground">—</span> : formatCurrency(averagePrice, 'pt')}
      </TableCell>
      <TableCell className="text-right">
        {isPrincipal ? (
          <span className="text-muted-foreground">—</span>
        ) : quoteIsLoading ? (
          <span className="animate-pulse text-muted-foreground">Loading…</span>
        ) : currentPrice !== null ? (
          formatCurrency(currentPrice, 'pt')
        ) : (
          <span className="text-muted-foreground">N/A</span>
        )}
      </TableCell>
      <TableCell
        className={`text-right ${!isManual && !noOrders && dailyChangePercent !== null ? profitColorClass(dailyChangePercent) : 'text-muted-foreground'}`}
      >
        {isManual || noOrders ? (
          '—'
        ) : quoteIsLoading ? (
          <span className="animate-pulse text-muted-foreground">Loading…</span>
        ) : dailyChangePercent !== null ? (
          formatPercent(dailyChangePercent)
        ) : (
          'N/A'
        )}
      </TableCell>
      <TableCell className="text-right">
        {noOrders ? <span className="text-muted-foreground">—</span> : formatCurrency(totalInvested, 'pt')}
      </TableCell>
      <TableCell className="text-right">
        {noOrders ? (
          <span className="text-muted-foreground">—</span>
        ) : quoteIsLoading ? (
          <span className="animate-pulse text-muted-foreground">Loading…</span>
        ) : currentTotal !== null ? (
          formatCurrency(currentTotal, 'pt')
        ) : (
          <span className="text-muted-foreground">N/A</span>
        )}
      </TableCell>
      <TableCell className={`text-right ${noOrders ? 'text-muted-foreground' : profitColorClass(profit)}`}>
        {noOrders ? (
          '—'
        ) : quoteIsLoading ? (
          <span className="animate-pulse text-muted-foreground">Loading…</span>
        ) : profit !== null ? (
          formatCurrency(profit, 'pt')
        ) : (
          <span className="text-muted-foreground">N/A</span>
        )}
      </TableCell>
      <TableCell className={`text-right ${noOrders ? 'text-muted-foreground' : profitColorClass(totalVariation)}`}>
        {noOrders ? (
          '—'
        ) : quoteIsLoading ? (
          <span className="animate-pulse text-muted-foreground">Loading…</span>
        ) : totalVariation !== null ? (
          formatPercent(totalVariation)
        ) : (
          <span className="text-muted-foreground">N/A</span>
        )}
      </TableCell>
      <TableCell className="text-right">
        {noOrders ? (
          <span className="text-muted-foreground">—</span>
        ) : quoteIsLoading ? (
          <span className="animate-pulse text-muted-foreground">Loading…</span>
        ) : portfolioWeight !== null ? (
          formatPortfolioPercent(portfolioWeight)
        ) : (
          <span className="text-muted-foreground">N/A</span>
        )}
      </TableCell>
    </TableRow>
  );
}

export function LatestCommentDate({ investmentId }: { investmentId: string }): React.JSX.Element {
  const { data: dates, isLoading, isError } = useLatestCommentDates();
  if (isLoading) return <span className="text-muted-foreground">…</span>;
  if (isError) return <span className="text-muted-foreground" title="Could not load comments">—</span>;
  const latestDateValue = dates?.[investmentId];
  if (!latestDateValue) return <span className="text-muted-foreground">—</span>;

  const latestDate = new Date(latestDateValue);
  if (Number.isNaN(latestDate.getTime())) return <span className="text-muted-foreground">—</span>;

  const sixMonthsAgo = new Date();
  sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 6);
  const twelveMonthsAgo = new Date();
  twelveMonthsAgo.setMonth(twelveMonthsAgo.getMonth() - 12);
  const twentyFourMonthsAgo = new Date();
  twentyFourMonthsAgo.setMonth(twentyFourMonthsAgo.getMonth() - 24);
  const ageClassName =
    latestDate >= sixMonthsAgo
      ? `font-bold ${getRecommendationColorClass(5)}`
      : latestDate >= twelveMonthsAgo
        ? `font-semibold ${getRecommendationColorClass(4)}`
        : latestDate >= twentyFourMonthsAgo
          ? `font-medium ${getRecommendationColorClass(3)}`
          : getRecommendationColorClass(2);

  return (
    <span className={ageClassName} title={latestDate.toLocaleString('pt-BR')}>
      {latestDate.toLocaleDateString('pt-BR')}
    </span>
  );
}
