import React from 'react';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { NativeSelect } from '@/components/ui/native-select';
import { useAllOrders } from '@/hooks/useOrders';
import type { OrderWithTicker } from '@/types/order';
import { computeOrderSellMetrics, summarizeFiiSales } from '@/lib/fii-sales';
import { isPrincipalBasedFixedIncomeSector } from '@/lib/investment-helpers';
import { formatQuantity } from '@/lib/utils';
import {
  formatCurrency,
  formatDateOnly,
  formatSignedCurrency,
} from '@/lib/format';
import { Button } from '@/components/ui/button';
import { useLanguage } from '@/contexts/language-context';

function orderTypeColorClass(type: string): string {
  if (type === 'BUY') return 'text-green-600';
  if (type === 'SELL') return 'text-red-600';
  if (type === 'BONUS') return 'text-blue-600';
  return 'text-purple-600';
}

function formatPlainSignedAmount(value: number): string {
  return `${value >= 0 ? '+' : '-'}R$ ${Math.abs(value).toFixed(2)}`;
}

/**
 * Displays a global list of all orders across all investments, latest first.
 * Shows ticker, type, quantity/factor, price, date, and total.
 */
export function AllOrdersSection(): React.JSX.Element {
  const { data: orders, isLoading, isError } = useAllOrders();
  const [showAllOrders, setShowAllOrders] = React.useState(false);
  const [orderFilter, setOrderFilter] = React.useState('all');
  const { language } = useLanguage();

  const salesYears = [
    ...new Set(
      (orders ?? [])
        .filter((order) => order.type === 'SELL')
        .map((order) => order.orderDate.slice(0, 4)),
    ),
  ].sort((a, b) => b.localeCompare(a));

  const filteredOrders = orders?.filter((order) => {
    if (orderFilter === 'all') return true;
    if (order.type !== 'SELL') return false;
    if (orderFilter === 'sales') return true;
    return order.orderDate.slice(0, 4) === orderFilter.slice('year:'.length);
  });

  const fiiSummary = summarizeFiiSales(filteredOrders ?? []);
  const visibleOrders = showAllOrders ? filteredOrders : filteredOrders?.slice(0, 15);

  const copy =
    language === 'pt'
      ? {
          filterLabel: 'Filtrar histórico de ordens',
          allOrders: 'Todas as ordens',
          allSales: 'Todas as vendas',
          salesIn: (year: string) => `Vendas de ${year}`,
          noSales: 'Nenhuma venda registrada neste filtro.',
          fiiSummary: 'Resumo das vendas de FIIs',
          fiiSalesCount: 'Vendas de FIIs',
          fiiSalesDetails: 'Detalhes das vendas de FIIs',
          fiiSaleDate: 'Data',
          fiiSaleProfit: 'Lucro',
          fiiSaleLoss: 'Prejuízo',
          fiiSaleUnavailable: 'Indisponível',
          fiiTotalSold: 'Total vendido',
          fiiTotalInvested: 'Valor investido',
          fiiProfit: 'Lucro realizado',
          fiiProfitUnavailable: (count: number) =>
            `Lucro indisponível: ${String(count)} venda(s) sem preço médio registrado.`,
        }
      : {
          filterLabel: 'Filter order history',
          allOrders: 'All orders',
          allSales: 'All sales',
          salesIn: (year: string) => `Sales in ${year}`,
          noSales: 'No sales recorded for this filter.',
          fiiSummary: 'FII sales summary',
          fiiSalesCount: 'FII sell orders',
          fiiSalesDetails: 'FII sale details',
          fiiSaleDate: 'Date',
          fiiSaleProfit: 'Profit',
          fiiSaleLoss: 'Loss',
          fiiSaleUnavailable: 'Unavailable',
          fiiTotalSold: 'Total sold',
          fiiTotalInvested: 'Amount invested',
          fiiProfit: 'Realized profit',
          fiiProfitUnavailable: (count: number) =>
            `Profit unavailable: ${String(count)} sale(s) have no recorded average price.`,
        };

  return (
    <div className="grid gap-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-lg font-semibold tracking-tight">Order History</h2>
        <NativeSelect
          aria-label={copy.filterLabel}
          value={orderFilter}
          onChange={(event) => {
            setOrderFilter(event.target.value);
            setShowAllOrders(false);
          }}
          className="max-w-[14rem]"
        >
          <option value="all">{copy.allOrders}</option>
          <option value="sales">{copy.allSales}</option>
          {salesYears.map((year) => (
            <option key={year} value={`year:${year}`}>
              {copy.salesIn(year)}
            </option>
          ))}
        </NativeSelect>
      </div>

      {isLoading && (
        <div className="rounded-md border">
          <Table className="min-w-[480px]">
            <TableHeader>
              <OrdersTableHeaderRow />
            </TableHeader>
            <TableBody>
              {Array.from({ length: 3 }).map((_, i) => (
                <TableRow key={i}>
                  {Array.from({ length: 6 }).map((__, j) => (
                    <TableCell key={j}>
                      <div className="h-4 w-full animate-pulse rounded bg-muted" />
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {isError && (
        <p className="py-4 text-center text-sm text-destructive">
          Unable to load order history.
        </p>
      )}

      {!isLoading && !isError && orders && orders.length === 0 && (
        <p className="py-4 text-center text-sm text-muted-foreground">
          No orders recorded yet.
        </p>
      )}

      {!isLoading && !isError && orders && orders.length > 0 && filteredOrders?.length === 0 && (
        <p className="py-4 text-center text-sm text-muted-foreground">{copy.noSales}</p>
      )}

      {!isLoading && !isError && orders && filteredOrders && filteredOrders.length > 0 && (
        <div className="rounded-md border">
          <Table className="min-w-[480px]">
            <TableHeader>
              <OrdersTableHeaderRow />
            </TableHeader>
            <TableBody>
              {visibleOrders?.map((order: OrderWithTicker) => {
                const isSellWithPm = order.type === 'SELL' && order.averagePriceAtSell !== null;
                const metrics = computeOrderSellMetrics(order);
                const profitColor =
                  metrics.profit === null
                    ? 'text-muted-foreground'
                    : metrics.profit > 0
                      ? 'text-green-600 dark:text-green-400'
                      : metrics.profit < 0
                        ? 'text-red-600 dark:text-red-400'
                        : 'text-foreground';

                const isPrincipal = isPrincipalBasedFixedIncomeSector(order.sector);

                return (
                  <React.Fragment key={order.id}>
                    <TableRow>
                      <TableCell className="font-medium">
                        <span>{order.ticker}</span>
                        {order.code && (
                          <span className="ml-1.5 inline-block rounded bg-muted px-1.5 py-0.5 text-[11px] font-normal text-muted-foreground">
                            {order.code}
                          </span>
                        )}
                      </TableCell>
                      <TableCell>
                        <span className={`${orderTypeColorClass(order.type)} font-medium`}>
                          {order.type}
                        </span>
                      </TableCell>
                      <TableCell className="text-right">
                        {order.type === 'SPLIT'
                          ? `×${formatQuantity(metrics.quantity)}`
                          : formatQuantity(metrics.quantity)}
                      </TableCell>
                      <TableCell className="text-right">
                        {order.type === 'SPLIT' || isPrincipal ? '—' : metrics.sellPrice.toFixed(2)}
                      </TableCell>
                      <TableCell className="text-right">
                        {order.contractedRate ? (
                          `${parseFloat(order.contractedRate).toFixed(2)}%`
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        {formatDateOnly(order.orderDate, 'pt')}
                      </TableCell>
                      <TableCell className="text-right">
                        {order.type === 'SPLIT' ? '—' : metrics.totalSold.toFixed(2)}
                      </TableCell>
                    </TableRow>
                    {isSellWithPm && metrics.averagePriceAtSell !== null && (
                      <TableRow className="bg-muted/30 hover:bg-muted/40">
                        <TableCell colSpan={7} className="py-1">
                          <div className="flex flex-wrap gap-x-4 gap-y-0.5 pl-2 text-xs text-muted-foreground">
                            <span>
                              PM:{' '}
                              <span className="font-medium text-foreground">
                                {formatCurrency(metrics.averagePriceAtSell, 'pt')}
                              </span>
                            </span>
                            <span>
                              Investido:{' '}
                              <span className="font-medium text-foreground">
                                {metrics.totalInvested !== null
                                  ? formatCurrency(metrics.totalInvested, 'pt')
                                  : '—'}
                              </span>
                            </span>
                            <span>
                              Vendido:{' '}
                              <span className="font-medium text-foreground">
                                {formatCurrency(metrics.totalSold, 'pt')}
                              </span>
                            </span>
                            <span>
                              Lucro:{' '}
                              <span className={`font-semibold ${profitColor}`}>
                                {metrics.profit !== null
                                  ? formatPlainSignedAmount(metrics.profit)
                                  : '—'}
                              </span>
                            </span>
                          </div>
                        </TableCell>
                      </TableRow>
                    )}
                  </React.Fragment>
                );
              })}
            </TableBody>
          </Table>
          {filteredOrders.length > 15 && (
            <div className="flex justify-center border-t p-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setShowAllOrders((current) => !current);
                }}
              >
                {showAllOrders
                  ? 'Show latest 15 orders'
                  : `Show all ${String(filteredOrders.length)} orders`}
              </Button>
            </div>
          )}
        </div>
      )}

      {!isLoading &&
        !isError &&
        (orderFilter === 'sales' || orderFilter.startsWith('year:')) &&
        fiiSummary.sales.length > 0 && (
          <section className="rounded-md border p-4" aria-label={copy.fiiSummary}>
            <h3 className="text-sm font-semibold">{copy.fiiSummary}</h3>
            <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <dt className="text-muted-foreground">{copy.fiiSalesCount}</dt>
                <dd className="font-medium">
                  <span className="group relative inline-flex">
                    <button
                      type="button"
                      aria-label={copy.fiiSalesDetails}
                      aria-describedby="fii-sales-tooltip"
                      className="cursor-help rounded-sm underline decoration-dotted underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {fiiSummary.sales.length}
                    </button>
                    <span
                      id="fii-sales-tooltip"
                      role="tooltip"
                      className="invisible absolute left-0 top-full z-30 w-72 max-w-[calc(100vw-3rem)] pt-2 text-left opacity-0 transition-opacity group-hover:visible group-hover:opacity-100 group-focus-within:visible group-focus-within:opacity-100"
                    >
                      <span className="block max-h-64 overflow-y-auto rounded-xl border border-border/80 bg-popover p-3 text-popover-foreground shadow-xl ring-1 ring-black/5">
                        <span className="mb-2 block text-xs font-semibold">
                          {copy.fiiSalesDetails}
                        </span>
                        <span className="grid gap-2">
                          {fiiSummary.sales.map((order) => {
                            const metrics = computeOrderSellMetrics(order);
                            const value =
                              metrics.profit === null
                                ? copy.fiiSaleUnavailable
                                : formatSignedCurrency(metrics.profit, language);

                            return (
                              <span
                                key={order.id}
                                className="flex items-start justify-between gap-3 border-t pt-2 text-xs"
                              >
                                <span className="min-w-0">
                                  <span className="block truncate font-medium">{order.ticker}</span>
                                  <span className="text-muted-foreground">
                                    {copy.fiiSaleDate}: {formatDateOnly(order.orderDate, language)}
                                  </span>
                                </span>
                                <span
                                  className={`shrink-0 font-semibold ${
                                    metrics.profit === null
                                      ? 'text-muted-foreground'
                                      : metrics.profit >= 0
                                        ? 'text-green-600 dark:text-green-400'
                                        : 'text-red-600 dark:text-red-400'
                                  }`}
                                >
                                  {metrics.profit === null
                                    ? value
                                    : `${metrics.profit >= 0 ? copy.fiiSaleProfit : copy.fiiSaleLoss}: ${value}`}
                                </span>
                              </span>
                            );
                          })}
                        </span>
                      </span>
                    </span>
                  </span>
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{copy.fiiTotalSold}</dt>
                <dd className="font-medium">{formatCurrency(fiiSummary.totalSold, 'pt')}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{copy.fiiTotalInvested}</dt>
                <dd className="font-medium">
                  {fiiSummary.realizedProfit === null
                    ? '—'
                    : formatCurrency(fiiSummary.totalInvested, 'pt')}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{copy.fiiProfit}</dt>
                <dd
                  className={`font-semibold ${
                    fiiSummary.realizedProfit === null
                      ? 'text-muted-foreground'
                      : fiiSummary.realizedProfit >= 0
                        ? 'text-green-600 dark:text-green-400'
                        : 'text-red-600 dark:text-red-400'
                  }`}
                >
                  {fiiSummary.realizedProfit === null
                    ? '—'
                    : formatPlainSignedAmount(fiiSummary.realizedProfit)}
                </dd>
              </div>
            </dl>
            {fiiSummary.realizedProfit === null && (
              <p className="mt-3 text-xs text-muted-foreground">
                {copy.fiiProfitUnavailable(fiiSummary.missingAveragePriceCount)}
              </p>
            )}
          </section>
        )}
    </div>
  );
}

function OrdersTableHeaderRow(): React.JSX.Element {
  return (
    <TableRow>
      <TableHead>Ticker</TableHead>
      <TableHead>Type</TableHead>
      <TableHead className="text-right">Quantity</TableHead>
      <TableHead className="text-right">Price (R$)</TableHead>
      <TableHead className="text-right">Rate (%)</TableHead>
      <TableHead className="text-right">Date</TableHead>
      <TableHead className="text-right">Total (R$)</TableHead>
    </TableRow>
  );
}
