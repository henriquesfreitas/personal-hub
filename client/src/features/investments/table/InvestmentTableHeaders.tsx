import React from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, MessageSquareText } from 'lucide-react';
import { TableHead, TableRow } from '@/components/ui/table';
import { useLanguage } from '@/contexts/language-context';
import { portfolioPlanCopy } from '@/i18n/portfolio-plan';
import { formatCurrency, formatPercent } from '@/lib/format';
import type { calculateDailyPortfolioVariation } from '@/lib/portfolio-variation';
import { profitColorClass, type SortKey, type SortState } from './table-helpers';

export interface TableHeaderRowProps {
  sort: SortState;
  onSort: (key: SortKey) => void;
}

interface SortableTableHeadProps {
  label: string;
  title?: string;
  sortKey: SortKey;
  sort: SortState;
  onSort: (key: SortKey) => void;
  className?: string;
}

export function PortfolioPlanNotesButton({ onClick }: { onClick: () => void }): React.JSX.Element {
  const { language } = useLanguage();
  const copy = portfolioPlanCopy[language];
  return (
    <button
      type="button"
      className="inline-flex items-center gap-1 text-sm font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:underline"
      onClick={onClick}
    >
      <MessageSquareText className="h-4 w-4" />
      {copy.link}
    </button>
  );
}

export function PortfolioPlanNotesTableRow({ onClick }: { onClick: () => void }): React.JSX.Element {
  return (
    <TableRow>
      <TableHead colSpan={17} className="py-2 text-right">
        <PortfolioPlanNotesButton onClick={onClick} />
      </TableHead>
    </TableRow>
  );
}

export function PortfolioVariationSummary({
  variation,
  label,
  isLoading,
  onClick,
}: {
  variation: ReturnType<typeof calculateDailyPortfolioVariation>;
  label: string;
  isLoading: boolean;
  onClick: () => void;
}): React.JSX.Element {
  return (
    <section className="rounded-xl border bg-muted/40 p-3" aria-label={label}>
      <p className="mb-2 text-xs font-medium text-muted-foreground">{label}</p>
      <div className="grid grid-cols-2 gap-2">
        <button type="button" onClick={onClick} className="text-left focus-visible:outline-none focus-visible:underline">
          <span className="block text-xs text-muted-foreground">Amount</span>
          <span className={`font-semibold tabular-nums ${variation ? profitColorClass(variation.amount) : 'text-muted-foreground'}`}>
            {isLoading ? 'Loading…' : variation ? formatCurrency(variation.amount, 'pt') : 'N/A'}
          </span>
        </button>
        <button type="button" onClick={onClick} className="text-right focus-visible:outline-none focus-visible:underline">
          <span className="block text-xs text-muted-foreground">Var %</span>
          <span className={`font-semibold tabular-nums ${variation ? profitColorClass(variation.percent) : 'text-muted-foreground'}`}>
            {isLoading ? 'Loading…' : variation ? formatPercent(variation.percent) : 'N/A'}
          </span>
        </button>
      </div>
    </section>
  );
}

export function PortfolioVariationSummaryRow({
  variation,
  label,
  isLoading,
  onClick,
}: {
  variation: ReturnType<typeof calculateDailyPortfolioVariation>;
  label: string;
  isLoading: boolean;
  onClick: () => void;
}): React.JSX.Element {
  return (
    <TableRow className="bg-muted/30">
      <TableHead colSpan={11} className="text-right text-xs font-medium text-muted-foreground">
        {label}
      </TableHead>
      <TableHead className="text-right">
        <button type="button" onClick={onClick} className={`font-semibold tabular-nums hover:underline focus-visible:outline-none focus-visible:underline ${variation ? profitColorClass(variation.amount) : 'text-muted-foreground'}`}>
          {isLoading ? 'Loading…' : variation ? formatCurrency(variation.amount, 'pt') : 'N/A'}
        </button>
      </TableHead>
      <TableHead className="text-right">
        <button type="button" onClick={onClick} className={`font-semibold tabular-nums hover:underline focus-visible:outline-none focus-visible:underline ${variation ? profitColorClass(variation.percent) : 'text-muted-foreground'}`}>
          {isLoading ? 'Loading…' : variation ? formatPercent(variation.percent) : 'N/A'}
        </button>
      </TableHead>
      <TableHead colSpan={3} />
    </TableRow>
  );
}

export function TableHeaderRow({ sort, onSort }: TableHeaderRowProps): React.JSX.Element {
  return (
    <TableRow>
      <SortableTableHead label="Ticker" sortKey="ticker" sort={sort} onSort={onSort} />
      <SortableTableHead label="Sector" sortKey="sector" sort={sort} onSort={onSort} />
      <SortableTableHead label="Qty" sortKey="quantity" sort={sort} onSort={onSort} className="text-right" />
      <SortableTableHead label="Avg Price" sortKey="averagePrice" sort={sort} onSort={onSort} className="text-right" />
      <SortableTableHead label="Price Now" sortKey="currentPrice" sort={sort} onSort={onSort} className="max-w-20 text-right whitespace-normal" />
      <SortableTableHead label="Var %" sortKey="dailyChangePercent" sort={sort} onSort={onSort} className="max-w-20 text-right whitespace-normal" />
      <SortableTableHead label="Sell" title="Target Sell" sortKey="targetSellPrice" sort={sort} onSort={onSort} className="max-w-20 text-right whitespace-normal" />
      <SortableTableHead label="Buy" title="Target Buy" sortKey="targetBuyPrice" sort={sort} onSort={onSort} className="max-w-20 text-right whitespace-normal" />
      <SortableTableHead label="Buy Qty" title="Target Buy Qty" sortKey="targetBuyQuantity" sort={sort} onSort={onSort} className="max-w-20 text-right whitespace-normal" />
      <SortableTableHead label="Sell Qty" title="Target Sell Qty" sortKey="targetSellQuantity" sort={sort} onSort={onSort} className="max-w-20 text-right whitespace-normal" />
      <SortableTableHead label="Total Invested" sortKey="totalInvested" sort={sort} onSort={onSort} className="text-right" />
      <SortableTableHead label="Current Total" sortKey="currentTotal" sort={sort} onSort={onSort} className="text-right" />
      <SortableTableHead label="Profit" sortKey="profit" sort={sort} onSort={onSort} className="text-right" />
      <SortableTableHead label="Var %" title="Variation %" sortKey="totalVariation" sort={sort} onSort={onSort} className="text-right" />
      <SortableTableHead label="%" title="Portfolio %" sortKey="portfolioWeight" sort={sort} onSort={onSort} className="text-right" />
      <TableHead className="text-right" title="Last comment or update">Comment Date</TableHead>
      <TableHead className="text-right">Actions</TableHead>
    </TableRow>
  );
}

export function CompactTableHeaderRow({ sort, onSort }: TableHeaderRowProps): React.JSX.Element {
  return (
    <TableRow>
      <SortableTableHead
        label="Ticker"
        sortKey="ticker"
        sort={sort}
        onSort={onSort}
        className="sticky left-0 z-20 bg-card shadow-[2px_0_3px_-2px_hsl(var(--border))]"
      />
      <SortableTableHead label="Sector" sortKey="sector" sort={sort} onSort={onSort} />
      <SortableTableHead label="Qty" sortKey="quantity" sort={sort} onSort={onSort} className="text-right" />
      <SortableTableHead label="Buy Qty" title="Target Buy Qty" sortKey="targetBuyQuantity" sort={sort} onSort={onSort} className="text-right" />
      <SortableTableHead label="Sell Qty" title="Target Sell Qty" sortKey="targetSellQuantity" sort={sort} onSort={onSort} className="text-right" />
      <SortableTableHead label="Avg Price" sortKey="averagePrice" sort={sort} onSort={onSort} className="text-right" />
      <SortableTableHead label="Price Now" sortKey="currentPrice" sort={sort} onSort={onSort} className="text-right" />
      <SortableTableHead label="Var %" sortKey="dailyChangePercent" sort={sort} onSort={onSort} className="text-right" />
      <SortableTableHead label="Total Invested" sortKey="totalInvested" sort={sort} onSort={onSort} className="text-right" />
      <SortableTableHead label="Current Total" sortKey="currentTotal" sort={sort} onSort={onSort} className="text-right" />
      <SortableTableHead label="Profit" sortKey="profit" sort={sort} onSort={onSort} className="text-right" />
      <SortableTableHead label="Var %" title="Variation %" sortKey="totalVariation" sort={sort} onSort={onSort} className="text-right" />
      <SortableTableHead label="%" title="Portfolio %" sortKey="portfolioWeight" sort={sort} onSort={onSort} className="text-right" />
    </TableRow>
  );
}

function SortableTableHead({
  label,
  title,
  sortKey,
  sort,
  onSort,
  className,
}: SortableTableHeadProps): React.JSX.Element {
  const isActive = sort.key === sortKey;
  const Icon = !isActive ? ArrowUpDown : sort.direction === 'ascending' ? ArrowUp : ArrowDown;
  const nextDirection = isActive && sort.direction === 'ascending' ? 'descending' : 'ascending';
  const accessibleLabel = title ?? label;

  return (
    <TableHead className={className} aria-sort={isActive ? sort.direction : 'none'}>
      <button
        type="button"
        className="inline-flex max-w-full cursor-pointer items-center gap-0.5 hover:text-foreground focus-visible:outline-none focus-visible:underline"
        onClick={() => { onSort(sortKey); }}
        aria-label={`Sort by ${accessibleLabel}, ${nextDirection}`}
        title={title}
      >
        <span className="max-w-full whitespace-normal text-center leading-tight">{label}</span>
        <Icon className="h-3 w-3 shrink-0" aria-hidden="true" />
      </button>
    </TableHead>
  );
}
