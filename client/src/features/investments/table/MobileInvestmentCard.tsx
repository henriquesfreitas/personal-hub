import React from 'react';
import { Archive, BellRing, PlusCircle } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { EditablePriceCell } from '@/components/EditablePriceCell';
import { useUpdateCurrentValue, useUpdateTargetPrices } from '@/hooks/useInvestments';
import { corporateEventsCopy } from '@/i18n/corporate-events';
import { formatCurrency, formatPercent } from '@/lib/format';
import {
  calculatePortfolioWeight,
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
import { LatestCommentDate, type InvestmentRowProps } from './InvestmentRow';
import { formatPortfolioPercent, hasNoOrders, profitColorClass } from './table-helpers';

export function MobileMetric({
  label,
  value,
  valueClassName = '',
}: {
  label: string;
  value: string;
  valueClassName?: string;
}): React.JSX.Element {
  return (
    <div className="min-w-0">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={`mt-0.5 truncate font-semibold tabular-nums ${valueClassName}`} title={value}>
        {value}
      </div>
    </div>
  );
}

export function MobileInvestmentCard({
  investment,
  pricesLoading = false,
  portfolioCurrentTotal,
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
  const noOrders = hasNoOrders(investment);
  const quantity = parseFloat(investment.position.quantity);
  const averagePrice = parseFloat(investment.position.averagePrice);
  const currentPrice = getInvestmentUnitPrice(investment);
  const totalInvested = noOrders ? 0 : calculateTotalInvested(quantity, averagePrice);
  const currentTotal = noOrders ? 0 : getInvestmentCurrentTotal(investment);
  const profit = noOrders ? 0 : calculateProfit(currentTotal, totalInvested);
  const totalVariation = noOrders ? 0 : calculateTotalVariation(profit, totalInvested);
  const displayLabel = getInvestmentDisplayName(investment);

  function saveTarget(
    field: 'targetSellPrice' | 'targetBuyPrice' | 'targetBuyQuantity' | 'targetSellQuantity',
    value: number | null,
  ): void {
    saveTargetPrices(
      { id: investment.id, [field]: value },
      { onError: () => toast.error(`Failed to save ${field} for ${displayLabel}`) },
    );
  }

  function handleCurrentValueSave(value: number | null): void {
    saveCurrentValue(
      { id: investment.id, currentValue: value },
      { onError: () => toast.error(`Failed to save Current Value for ${displayLabel}`) },
    );
  }

  return (
    <article className="rounded-xl border bg-card p-4 shadow-sm">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <button
              type="button"
              onClick={() => { onTickerClick(investment.id, investment.ticker, investment.sector, investment.recommendation); }}
              aria-label={`View comments for ${displayLabel}`}
              className={`max-w-full break-words text-left text-base font-semibold underline-offset-2 hover:underline focus-visible:outline-none focus-visible:underline ${getRecommendationColorClass(investment.recommendation)}`}
            >
              {displayLabel}
            </button>
            {pendingEventCount > 0 && onCorporateEventBadgeClick && (
              <button
                type="button"
                onClick={() => { onCorporateEventBadgeClick(investment.id); }}
                title={corporateEventsCopy[language].monitoring.rowBadgeTitle(pendingEventCount)}
                aria-label={`${displayLabel}: ${corporateEventsCopy[language].monitoring.rowBadgeTitle(pendingEventCount)}`}
                className="inline-flex items-center gap-1 rounded-full bg-amber-500/20 px-2 py-0.5 text-xs font-bold text-amber-800 hover:bg-amber-500/30 dark:text-amber-300"
              >
                <BellRing className="h-3 w-3" aria-hidden="true" />
                <span>{pendingEventCount}</span>
              </button>
            )}
            <span
              title="Daily variation"
              className={`shrink-0 rounded-md bg-muted px-2 py-1 text-xs font-semibold tabular-nums ${investment.type === 'STOCK' && investment.quote ? profitColorClass(investment.quote.dailyChangePercent) : 'text-muted-foreground'}`}
            >
              {quoteIsLoading
                ? 'Loading…'
                : investment.type === 'STOCK' && investment.quote
                  ? formatPercent(investment.quote.dailyChangePercent)
                  : '—'}
            </span>
          </div>
          {investment.sector && <p className="mt-0.5 text-xs text-muted-foreground">{investment.sector}</p>}
        </div>
        <div className="flex shrink-0 gap-1">
          <Button variant="outline" size="sm" className="h-9 px-2.5" onClick={() => { onAddOrder(investment); }} aria-label={`Add order for ${displayLabel}`}>
            <PlusCircle className="mr-1.5 h-4 w-4" /> Order
          </Button>
          <Button variant="ghost" size="sm" className="h-9 w-9 p-0 text-destructive hover:text-destructive" onClick={() => { onArchive(investment); }} aria-label={`Archive ${displayLabel}`}>
            <Archive className="h-4 w-4" />
          </Button>
        </div>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-x-3 gap-y-3 border-t pt-3">
        <MobileMetric label="Quantity" value={noOrders || isPrincipal ? '—' : formatQuantity(quantity)} />
        {isManual && !isPrincipal ? (
          <div className="min-w-0">
            <div className="text-xs text-muted-foreground">Price now</div>
            <div className="mt-0.5 font-semibold tabular-nums">
              <EditablePriceCell
                value={investment.currentValue !== null ? Number(investment.currentValue) : null}
                onSave={handleCurrentValueSave}
                isPending={isSavingCurrentValue}
                ariaLabel={`Edit Current Value for ${displayLabel}`}
              />
            </div>
          </div>
        ) : (
          <MobileMetric
            label="Price now"
            value={isPrincipal ? '—' : quoteIsLoading ? 'Loading…' : currentPrice === null ? 'N/A' : formatCurrency(currentPrice, 'pt')}
          />
        )}
        {isPrincipal && !noOrders ? (
          <div className="min-w-0">
            <div className="text-xs text-muted-foreground">Current total</div>
            <div className="mt-0.5 font-semibold tabular-nums">
              <EditablePriceCell
                value={investment.currentValue !== null ? Number(investment.currentValue) : null}
                onSave={handleCurrentValueSave}
                isPending={isSavingCurrentValue}
                ariaLabel={`Edit Current Total for ${displayLabel}`}
              />
            </div>
          </div>
        ) : (
          <MobileMetric
            label="Position value"
            value={noOrders ? '—' : quoteIsLoading ? 'Loading…' : currentTotal !== null ? formatCurrency(currentTotal, 'pt') : 'N/A'}
          />
        )}
        <MobileMetric
          label="Profit"
          value={noOrders ? '—' : quoteIsLoading ? 'Loading…' : profit !== null ? formatCurrency(profit, 'pt') : 'N/A'}
          valueClassName={noOrders || quoteIsLoading ? '' : profitColorClass(profit)}
        />
      </div>

      <details className="mt-3 border-t pt-2 text-sm">
        <summary className="cursor-pointer py-1 font-medium text-primary">More details and targets</summary>
        <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-3">
          <MobileMetric label="Average price" value={noOrders || isManual ? '—' : formatCurrency(averagePrice, 'pt')} />
          <MobileMetric
            label="Variation"
            value={noOrders ? '—' : quoteIsLoading ? 'Loading…' : totalVariation !== null ? formatPercent(totalVariation) : 'N/A'}
            valueClassName={noOrders || quoteIsLoading ? '' : profitColorClass(totalVariation)}
          />
          <div className="grid gap-1">
            <span className="text-xs text-muted-foreground">Target sell</span>
            <EditablePriceCell
              value={investment.targetSellPrice !== null ? Number(investment.targetSellPrice) : null}
              onSave={(value) => { saveTarget('targetSellPrice', value); }}
              isPending={isSavingTargets}
              ariaLabel={`Edit Target Sell price for ${displayLabel}`}
            />
          </div>
          <div className="grid gap-1">
            <span className="text-xs text-muted-foreground">Target buy</span>
            <EditablePriceCell
              value={investment.targetBuyPrice !== null ? Number(investment.targetBuyPrice) : null}
              onSave={(value) => { saveTarget('targetBuyPrice', value); }}
              isPending={isSavingTargets}
              ariaLabel={`Edit Target Buy price for ${displayLabel}`}
            />
          </div>
          <div className="grid gap-1">
            <span className="text-xs text-muted-foreground">Target buy quantity</span>
            <EditablePriceCell
              value={investment.targetBuyQuantity !== null ? Number(investment.targetBuyQuantity) : null}
              onSave={(value) => { saveTarget('targetBuyQuantity', value); }}
              isPending={isSavingTargets}
              formatValue={formatQuantity}
              step="0.00000001"
              ariaLabel={`Edit Target Buy Quantity for ${displayLabel}`}
            />
          </div>
          <div className="grid gap-1">
            <span className="text-xs text-muted-foreground">Target sell quantity</span>
            <EditablePriceCell
              value={investment.targetSellQuantity !== null ? Number(investment.targetSellQuantity) : null}
              onSave={(value) => { saveTarget('targetSellQuantity', value); }}
              isPending={isSavingTargets}
              formatValue={formatQuantity}
              step="0.00000001"
              ariaLabel={`Edit Target Sell Quantity for ${displayLabel}`}
            />
          </div>
          {isManual && (
            <div className="grid gap-1">
              <span className="text-xs text-muted-foreground">{isPrincipal ? 'Current total' : 'Current value'}</span>
              <EditablePriceCell
                value={investment.currentValue !== null ? Number(investment.currentValue) : null}
                onSave={handleCurrentValueSave}
                isPending={isSavingCurrentValue}
                ariaLabel={isPrincipal ? `Edit Current Total for ${displayLabel}` : `Edit Current Value for ${displayLabel}`}
              />
            </div>
          )}
          <div className="col-span-2 flex items-center justify-between border-t pt-2">
            <span className="text-xs text-muted-foreground">Portfolio weight</span>
            <span>
              {noOrders
                ? '—'
                : quoteIsLoading
                  ? 'Loading…'
                  : formatPortfolioPercent(calculatePortfolioWeight(currentTotal ?? totalInvested, portfolioCurrentTotal) ?? 0)}
            </span>
          </div>
          <div className="col-span-2 flex items-center justify-between">
            <span className="text-xs text-muted-foreground">Last comment</span>
            <LatestCommentDate investmentId={investment.id} />
          </div>
        </div>
      </details>
    </article>
  );
}
