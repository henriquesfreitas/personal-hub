import React from 'react';
import { useLatestCommentDates } from '@/hooks/useComments';
import { formatDate, formatNullableCurrency, formatPercent } from '@/lib/format';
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
  isPrincipalBasedFixedIncome,
} from '@/lib/investment-helpers';
import { formatQuantity } from '@/lib/utils';
import type { ArchivedInvestmentItem, InvestmentListItem } from '@/types/investment';
import {
  formatPercentValue,
  formatRatio,
  getMetricColorClass,
  profitColorClass,
} from './fundamental-helpers';
import { DetailField, RecommendationEditor, SectorEditor } from './InvestmentMetaEditors';
import { PriceHistoryChart } from './PriceHistoryChart';

export function TickerInvestmentDetails({
  investment,
  activeInvestments,
  investmentId,
  sector,
  recommendation,
}: {
  investment: InvestmentListItem | ArchivedInvestmentItem;
  activeInvestments: InvestmentListItem[];
  investmentId: string;
  sector: string | null;
  recommendation: number | null;
}): React.JSX.Element {
  const { data: latestCommentDates } = useLatestCommentDates();
  const quantity = Number(investment.position.quantity);
  const averagePrice = Number(investment.position.averagePrice);
  const hasPosition = quantity > 0;
  const isArchived = investment.archivedAt !== null;
  const isPrincipal = isPrincipalBasedFixedIncome(investment);
  const quote = 'quote' in investment ? investment.quote : null;
  const valuationTarget = { ...investment, quote };
  const currentPrice = getInvestmentUnitPrice(valuationTarget);
  const totalInvested = calculateTotalInvested(quantity, averagePrice);
  const currentTotal = getInvestmentCurrentTotal(valuationTarget);
  const profit = calculateProfit(currentTotal, totalInvested);
  const totalVariation = calculateTotalVariation(profit, totalInvested);
  const dailyVariation =
    investment.type === 'STOCK' && hasPosition ? (quote?.dailyChangePercent ?? null) : null;
  const fundamentals = investment.type === 'STOCK' ? quote?.fundamentals : undefined;
  const targetSellPrice =
    investment.targetSellPrice !== null ? Number(investment.targetSellPrice) : null;
  const targetBuyPrice =
    investment.targetBuyPrice !== null ? Number(investment.targetBuyPrice) : null;
  const targetSellColor =
    currentPrice !== null && targetSellPrice !== null && currentPrice >= targetSellPrice
      ? 'text-green-600 dark:text-green-400'
      : '';
  const targetBuyColor =
    currentPrice !== null && targetBuyPrice !== null && currentPrice <= targetBuyPrice
      ? 'text-green-600 dark:text-green-400'
      : '';
  const portfolioCurrentTotal = activeInvestments.reduce((total, item) => {
    const itemQuantity = Number(item.position.quantity);
    const itemAveragePrice = Number(item.position.averagePrice);
    return (
      total + (getInvestmentCurrentTotal(item) ?? calculateTotalInvested(itemQuantity, itemAveragePrice))
    );
  }, 0);
  const portfolioWeight = isArchived
    ? null
    : calculatePortfolioWeight(currentTotal ?? totalInvested, portfolioCurrentTotal);
  const commentDate = latestCommentDates?.[investment.id];
  const formatBrlOrNa = (value: number | null): string =>
    formatNullableCurrency(value, 'pt', 'N/A');
  const formatPercentOrNa = (value: number | null): string =>
    value === null ? 'N/A' : formatPercent(value);

  return (
    <div className="grid gap-3 border-t px-3 py-3">
      {investment.type === 'STOCK' && <PriceHistoryChart investmentId={investmentId} />}
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
        <DetailField label="Ticker" value={getInvestmentDisplayName(investment)} />
        <DetailField label="Sector" value={sector ?? '—'} />
        <DetailField
          label="Quantity"
          value={hasPosition && !isPrincipal ? formatQuantity(quantity) : '—'}
        />
        <DetailField
          label="Average price"
          value={hasPosition && investment.type === 'STOCK' ? formatBrlOrNa(averagePrice) : '—'}
        />
        <DetailField label="Price now" value={isPrincipal ? '—' : formatBrlOrNa(currentPrice)} />
        <DetailField
          label="Daily variation"
          value={investment.type === 'STOCK' && hasPosition ? formatPercentOrNa(dailyVariation) : '—'}
          valueClassName={
            investment.type === 'STOCK' && hasPosition
              ? profitColorClass(dailyVariation)
              : 'text-muted-foreground'
          }
        />
        {investment.type === 'STOCK' && (
          <>
            <DetailField
              label="P/L"
              value={formatRatio(fundamentals?.pl)}
              help="Price-to-earnings (P/E) compares a share's price with its earnings per share. It roughly indicates how much investors pay for each R$1 of annual earnings. There is no universal healthy cutoff: compare companies in the same sector and the company's own history. Negative or near-zero earnings make this ratio misleading."
            />
            <DetailField
              label="P/VP"
              value={formatRatio(fundamentals?.pvp)}
              help="Price-to-book (P/B) compares market price per share with book value per share. Below 1x means the share trades below its reported book value, but this can reflect either an opportunity or concerns about the business. It is generally more useful for banks and asset-heavy companies; compare with sector peers."
            />
            <DetailField
              label="ROE"
              value={formatPercentValue(fundamentals?.roe)}
              valueClassName={getMetricColorClass('roe', fundamentals?.roe)}
              help="Return on equity (ROE) is net income divided by shareholders' equity. It measures profit generated for each R$1 of book equity. As a rough rule of thumb, sustained ROE above 15% is often considered strong; compare with similar companies, because leverage and one-off profits can inflate it."
            />
            <DetailField
              label="Dividend Yield"
              value={formatPercentValue(fundamentals?.dividendYield)}
            />
            <DetailField
              label="Dívida Líquida / EBITDA"
              value={formatRatio(fundamentals?.netDebtToEbitda)}
              valueClassName={getMetricColorClass('netDebtToEbitda', fundamentals?.netDebtToEbitda)}
              help="Net debt-to-EBITDA compares net debt with annual EBITDA. As a rough measure, it estimates how many years of unchanged EBITDA would equal net debt; it does not account for interest, taxes, capital spending, or cash-flow changes. Below 2x is generally considered comfortable; 2x–3.5x calls for attention; above 3.5x signals higher leverage. These are broad reference ranges, and banks and other financial companies are usually not comparable with this metric."
            />
          </>
        )}
        <DetailField
          label="Target sell"
          value={targetSellPrice !== null ? formatBrlOrNa(targetSellPrice) : '—'}
          valueClassName={targetSellColor}
        />
        <DetailField
          label="Target buy"
          value={targetBuyPrice !== null ? formatBrlOrNa(targetBuyPrice) : '—'}
          valueClassName={targetBuyColor}
        />
        <DetailField
          label="Target buy quantity"
          value={
            investment.targetBuyQuantity !== null
              ? formatQuantity(Number(investment.targetBuyQuantity))
              : '—'
          }
        />
        <DetailField label="Total invested" value={hasPosition ? formatBrlOrNa(totalInvested) : '—'} />
        <DetailField label="Current total" value={hasPosition ? formatBrlOrNa(currentTotal) : '—'} />
        <DetailField
          label="Profit"
          value={hasPosition ? formatBrlOrNa(profit) : '—'}
          valueClassName={hasPosition ? profitColorClass(profit) : 'text-muted-foreground'}
        />
        <DetailField
          label="Variation"
          value={hasPosition ? formatPercentOrNa(totalVariation) : '—'}
          valueClassName={hasPosition ? profitColorClass(totalVariation) : 'text-muted-foreground'}
        />
        <DetailField
          label="Portfolio %"
          value={hasPosition && portfolioWeight !== null ? `${portfolioWeight.toFixed(1)}%` : '—'}
        />
        <DetailField
          label="Comment date"
          value={commentDate ? formatDate(commentDate, 'pt') : '—'}
        />
      </dl>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-lg bg-muted/40 px-3 py-3">
        <SectorEditor investmentId={investmentId} currentSector={sector} />
        <RecommendationEditor
          key={investmentId}
          investmentId={investmentId}
          recommendation={recommendation}
        />
      </div>
    </div>
  );
}
