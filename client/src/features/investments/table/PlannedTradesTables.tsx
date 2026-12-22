import React from 'react';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatCurrency, formatPercent } from '@/lib/format';
import { getInvestmentDisplayName, getInvestmentUnitPrice } from '@/lib/investment-helpers';
import { getRecommendationColorClass } from '@/lib/recommendation';
import { formatQuantity } from '@/lib/utils';
import type { InvestmentListItem } from '@/types/investment';
import { MobileMetric } from './MobileInvestmentCard';
import { profitColorClass } from './table-helpers';

type TickerClickHandler = (
  id: string,
  ticker: string,
  sector: string | null,
  recommendation: number | null,
) => void;

interface PlannedTradesTableProps {
  investments: InvestmentListItem[];
  pricesLoading?: boolean;
  onTickerClick: TickerClickHandler;
}

/** Read-only summary of intended purchases, based on editable target buy quantities. */
export function BuyPlanTable({
  investments,
  pricesLoading = false,
  onTickerClick,
}: PlannedTradesTableProps): React.JSX.Element | null {
  const plannedBuys = investments
    .filter(
      (investment) =>
        investment.targetBuyQuantity !== null &&
        Number.isFinite(Number(investment.targetBuyQuantity)) &&
        Number(investment.targetBuyQuantity) > 0,
    )
    .map((investment) => {
      const currentPrice = getInvestmentUnitPrice(investment);
      const buyQuantity = Number(investment.targetBuyQuantity);
      return {
        investment,
        currentPrice,
        buyQuantity,
        buyValue: currentPrice !== null ? currentPrice * buyQuantity : null,
      };
    });

  if (plannedBuys.length === 0) return null;

  const hasMissingPrice = plannedBuys.some((buy) => buy.buyValue === null);
  const plannedPricesLoading =
    pricesLoading &&
    plannedBuys.some(({ investment }) => investment.type === 'STOCK' && investment.quote === null);
  const combinedValue = plannedBuys.reduce((total, buy) => total + (buy.buyValue ?? 0), 0);

  return (
    <section id="planned-buys" className="mt-6 scroll-mt-4" aria-labelledby="buy-plan-heading">
      <div className="mb-2 flex items-center justify-between gap-3">
        <h2 id="buy-plan-heading" className="text-lg font-semibold">Planned Buys</h2>
        <a href="#top" className="shrink-0 text-xs font-medium text-primary hover:underline">Back to top ↑</a>
      </div>
      <div className="hidden rounded-md border md:block">
        <Table className="min-w-[640px] [&_th]:px-2 [&_td]:px-2">
          <TableHeader>
            <TableRow>
              <TableHead>Ticker</TableHead>
              <TableHead className="text-right">Price Now</TableHead>
              <TableHead className="text-right">Var %</TableHead>
              <TableHead className="text-right">Sell</TableHead>
              <TableHead className="text-right">Buy</TableHead>
              <TableHead className="text-right">Buy Qty</TableHead>
              <TableHead className="text-right">Total (Buy Qty × Price Now)</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {plannedBuys.map(({ investment, currentPrice, buyQuantity, buyValue }) => (
              <TableRow key={investment.id}>
                <TableCell className="font-medium">
                  <button
                    type="button"
                    onClick={() => { onTickerClick(investment.id, investment.ticker, investment.sector, investment.recommendation); }}
                    aria-label={`View comments for ${getInvestmentDisplayName(investment)}`}
                    className={`cursor-pointer text-left underline-offset-2 hover:underline focus-visible:outline-none focus-visible:underline ${getRecommendationColorClass(investment.recommendation)}`}
                  >
                    {getInvestmentDisplayName(investment)}
                  </button>
                </TableCell>
                <TableCell className="text-right">
                  {pricesLoading && investment.type === 'STOCK' && !investment.quote ? (
                    <span className="animate-pulse text-muted-foreground">Loading…</span>
                  ) : currentPrice !== null ? (
                    formatCurrency(currentPrice, 'pt')
                  ) : (
                    <span className="text-muted-foreground">N/A</span>
                  )}
                </TableCell>
                <TableCell
                  className={`text-right ${investment.type === 'STOCK' && investment.quote ? profitColorClass(investment.quote.dailyChangePercent) : 'text-muted-foreground'}`}
                >
                  {investment.type === 'STOCK' && investment.quote
                    ? formatPercent(investment.quote.dailyChangePercent)
                    : '—'}
                </TableCell>
                <TableCell className="text-right">
                  {investment.targetSellPrice !== null ? (
                    formatCurrency(parseFloat(investment.targetSellPrice), 'pt')
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </TableCell>
                <TableCell className="text-right">
                  {investment.targetBuyPrice !== null ? (
                    formatCurrency(parseFloat(investment.targetBuyPrice), 'pt')
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </TableCell>
                <TableCell className="text-right">{formatQuantity(buyQuantity)}</TableCell>
                <TableCell className="text-right">
                  {pricesLoading && investment.type === 'STOCK' && !investment.quote ? (
                    <span className="animate-pulse text-muted-foreground">Loading…</span>
                  ) : buyValue !== null ? (
                    formatCurrency(buyValue, 'pt')
                  ) : (
                    <span className="text-muted-foreground">N/A</span>
                  )}
                </TableCell>
              </TableRow>
            ))}
            <TableRow>
              <TableCell colSpan={6} className="text-right font-semibold">
                Combined total{hasMissingPrice ? ' (partial)' : ''}
              </TableCell>
              <TableCell className="text-right font-semibold">
                {plannedPricesLoading ? (
                  <span className="animate-pulse text-muted-foreground">Loading…</span>
                ) : (
                  formatCurrency(combinedValue, 'pt')
                )}
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </div>
      <div className="grid gap-3 md:hidden">
        {plannedBuys.map(({ investment, currentPrice, buyQuantity, buyValue }) => (
          <article key={investment.id} className="rounded-xl border bg-card p-4 shadow-sm">
            <h3 className="break-words font-semibold">
              <button
                type="button"
                onClick={() => { onTickerClick(investment.id, investment.ticker, investment.sector, investment.recommendation); }}
                aria-label={`View comments for ${getInvestmentDisplayName(investment)}`}
                className={`text-left underline-offset-2 hover:underline focus-visible:outline-none focus-visible:underline ${getRecommendationColorClass(investment.recommendation)}`}
              >
                {getInvestmentDisplayName(investment)}
              </button>
            </h3>
            {investment.sector && <p className="mt-0.5 text-xs text-muted-foreground">{investment.sector}</p>}
            <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-3 border-t pt-3">
              <MobileMetric
                label="Price now"
                value={pricesLoading && investment.type === 'STOCK' && !investment.quote ? 'Loading…' : currentPrice !== null ? formatCurrency(currentPrice, 'pt') : 'N/A'}
              />
              <MobileMetric
                label="Daily variation"
                value={investment.type === 'STOCK' && investment.quote ? formatPercent(investment.quote.dailyChangePercent) : '—'}
                valueClassName={investment.type === 'STOCK' && investment.quote ? profitColorClass(investment.quote.dailyChangePercent) : ''}
              />
              <MobileMetric label="Sell" value={investment.targetSellPrice !== null ? formatCurrency(Number(investment.targetSellPrice), 'pt') : '—'} />
              <MobileMetric label="Target buy" value={investment.targetBuyPrice !== null ? formatCurrency(Number(investment.targetBuyPrice), 'pt') : '—'} />
              <MobileMetric label="Buy quantity" value={formatQuantity(buyQuantity)} />
              <MobileMetric
                label="Estimated total"
                value={pricesLoading && investment.type === 'STOCK' && !investment.quote ? 'Loading…' : buyValue !== null ? formatCurrency(buyValue, 'pt') : 'N/A'}
              />
            </div>
          </article>
        ))}
        <div className="flex items-center justify-between rounded-lg bg-muted/60 px-4 py-3 text-sm font-semibold">
          <span>Combined total{hasMissingPrice ? ' (partial)' : ''}</span>
          <span className="tabular-nums">{plannedPricesLoading ? 'Loading…' : formatCurrency(combinedValue, 'pt')}</span>
        </div>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">Information only. Edit planned buy quantities in the investment details above.</p>
    </section>
  );
}

/** Read-only summary of intended sales, valued at the latest available price. */
export function SellPlanTable({
  investments,
  pricesLoading = false,
  onTickerClick,
}: PlannedTradesTableProps): React.JSX.Element | null {
  const plannedSells = investments
    .filter(
      (investment) =>
        investment.targetSellQuantity !== null &&
        Number.isFinite(Number(investment.targetSellQuantity)) &&
        Number(investment.targetSellQuantity) > 0,
    )
    .map((investment) => {
      const currentPrice = getInvestmentUnitPrice(investment);
      const sellQuantity = Number(investment.targetSellQuantity);
      return {
        investment,
        currentPrice,
        sellQuantity,
        sellValue: currentPrice !== null ? currentPrice * sellQuantity : null,
      };
    });

  if (plannedSells.length === 0) return null;

  const hasMissingPrice = plannedSells.some((sell) => sell.sellValue === null);
  const plannedPricesLoading =
    pricesLoading &&
    plannedSells.some(({ investment }) => investment.type === 'STOCK' && investment.quote === null);
  const combinedValue = plannedSells.reduce((total, sell) => total + (sell.sellValue ?? 0), 0);

  return (
    <section id="planned-sells" className="mt-6 scroll-mt-4" aria-labelledby="sell-plan-heading">
      <div className="mb-2 flex items-center justify-between gap-3">
        <h2 id="sell-plan-heading" className="text-lg font-semibold">Planned Sells</h2>
        <a href="#top" className="shrink-0 text-xs font-medium text-primary hover:underline">Back to top ↑</a>
      </div>
      <div className="hidden rounded-md border md:block">
        <Table className="min-w-[640px] [&_th]:px-2 [&_td]:px-2">
          <TableHeader>
            <TableRow>
              <TableHead>Ticker</TableHead>
              <TableHead className="text-right">Price Now</TableHead>
              <TableHead className="text-right">Sell</TableHead>
              <TableHead className="text-right">Buy</TableHead>
              <TableHead className="text-right">Sell Qty</TableHead>
              <TableHead className="text-right">Estimated Total</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {plannedSells.map(({ investment, currentPrice, sellQuantity, sellValue }) => (
              <TableRow key={investment.id}>
                <TableCell className="font-medium">
                  <button
                    type="button"
                    onClick={() => { onTickerClick(investment.id, investment.ticker, investment.sector, investment.recommendation); }}
                    aria-label={`View comments for ${getInvestmentDisplayName(investment)}`}
                    className={`cursor-pointer text-left underline-offset-2 hover:underline focus-visible:outline-none focus-visible:underline ${getRecommendationColorClass(investment.recommendation)}`}
                  >
                    {getInvestmentDisplayName(investment)}
                  </button>
                </TableCell>
                <TableCell className="text-right">
                  {pricesLoading && investment.type === 'STOCK' && !investment.quote ? (
                    <span className="animate-pulse text-muted-foreground">Loading…</span>
                  ) : currentPrice !== null ? (
                    formatCurrency(currentPrice, 'pt')
                  ) : (
                    <span className="text-muted-foreground">N/A</span>
                  )}
                </TableCell>
                <TableCell className="text-right">
                  {investment.targetSellPrice !== null ? (
                    formatCurrency(parseFloat(investment.targetSellPrice), 'pt')
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </TableCell>
                <TableCell className="text-right">
                  {investment.targetBuyPrice !== null ? (
                    formatCurrency(parseFloat(investment.targetBuyPrice), 'pt')
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </TableCell>
                <TableCell className="text-right">{formatQuantity(sellQuantity)}</TableCell>
                <TableCell className="text-right">
                  {pricesLoading && investment.type === 'STOCK' && !investment.quote ? (
                    <span className="animate-pulse text-muted-foreground">Loading…</span>
                  ) : sellValue !== null ? (
                    formatCurrency(sellValue, 'pt')
                  ) : (
                    <span className="text-muted-foreground">N/A</span>
                  )}
                </TableCell>
              </TableRow>
            ))}
            <TableRow>
              <TableCell colSpan={5} className="text-right font-semibold">
                Combined total{hasMissingPrice ? ' (partial)' : ''}
              </TableCell>
              <TableCell className="text-right font-semibold">
                {plannedPricesLoading ? (
                  <span className="animate-pulse text-muted-foreground">Loading…</span>
                ) : (
                  formatCurrency(combinedValue, 'pt')
                )}
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </div>
      <div className="grid gap-3 md:hidden">
        {plannedSells.map(({ investment, currentPrice, sellQuantity, sellValue }) => (
          <article key={investment.id} className="rounded-xl border bg-card p-4 shadow-sm">
            <h3 className="break-words font-semibold">
              <button
                type="button"
                onClick={() => { onTickerClick(investment.id, investment.ticker, investment.sector, investment.recommendation); }}
                aria-label={`View comments for ${getInvestmentDisplayName(investment)}`}
                className={`text-left underline-offset-2 hover:underline focus-visible:outline-none focus-visible:underline ${getRecommendationColorClass(investment.recommendation)}`}
              >
                {getInvestmentDisplayName(investment)}
              </button>
            </h3>
            <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-3 border-t pt-3">
              <MobileMetric
                label="Price now"
                value={pricesLoading && investment.type === 'STOCK' && !investment.quote ? 'Loading…' : currentPrice !== null ? formatCurrency(currentPrice, 'pt') : 'N/A'}
              />
              <MobileMetric label="Sell" value={investment.targetSellPrice !== null ? formatCurrency(Number(investment.targetSellPrice), 'pt') : '—'} />
              <MobileMetric label="Sell quantity" value={formatQuantity(sellQuantity)} />
              <MobileMetric label="Buy" value={investment.targetBuyPrice !== null ? formatCurrency(Number(investment.targetBuyPrice), 'pt') : '—'} />
              <MobileMetric
                label="Estimated total"
                value={pricesLoading && investment.type === 'STOCK' && !investment.quote ? 'Loading…' : sellValue !== null ? formatCurrency(sellValue, 'pt') : 'N/A'}
              />
            </div>
          </article>
        ))}
        <div className="flex items-center justify-between rounded-lg bg-muted/60 px-4 py-3 text-sm font-semibold">
          <span>Combined total{hasMissingPrice ? ' (partial)' : ''}</span>
          <span className="tabular-nums">{plannedPricesLoading ? 'Loading…' : formatCurrency(combinedValue, 'pt')}</span>
        </div>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">Information only. Edit planned sell quantities in the investment details above.</p>
    </section>
  );
}
