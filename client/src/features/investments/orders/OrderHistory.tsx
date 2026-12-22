import React, { useState } from 'react';
import { Pencil, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useLanguage } from '@/contexts/language-context';
import { useDeleteOrder, useOrders } from '@/hooks/useOrders';
import { calculateSellProfit, calculateSellTotalInvested } from '@/lib/investment-calculator';
import { formatQuantity } from '@/lib/utils';
import type { OrderListItem } from '@/types/order';
import { EditOrderRow } from './EditOrderRow';
import {
  computeTotal,
  formatOrderDate,
  orderTypeColorClass,
  type OrderAssetMode,
} from './order-form-helpers';

interface OrderHistoryProps {
  investmentId: string;
  mode: OrderAssetMode;
}

export function OrderHistory({ investmentId, mode }: OrderHistoryProps): React.JSX.Element {
  const { isTreasury, isFixedIncome, isPrincipalFixedIncome } = mode;
  const { data: orders, isLoading, isError, error } = useOrders(investmentId);
  const [editingOrderId, setEditingOrderId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const deleteOrder = useDeleteOrder(investmentId);
  const { language } = useLanguage();
  const metaLabels =
    language === 'pt'
      ? { code: 'Código', rate: 'Taxa', maturity: 'Vencimento' }
      : { code: 'Code', rate: 'Rate', maturity: 'Maturity' };

  if (isLoading) {
    return <p className="py-4 text-center text-sm text-muted-foreground">Loading orders…</p>;
  }

  if (isError) {
    return (
      <p className="py-4 text-center text-sm text-destructive" role="alert">
        Could not load orders: {error.message}
      </p>
    );
  }

  if (!orders || orders.length === 0) {
    return <p className="py-4 text-center text-sm text-muted-foreground">No orders recorded yet</p>;
  }

  const colSpan = isTreasury ? 7 : 6;

  function handleDeleteConfirm(orderId: string): void {
    deleteOrder.mutate(orderId, {
      onSuccess: () => {
        toast.success('Order deleted');
        setConfirmDeleteId(null);
      },
      onError: (err: Error) => {
        toast.error(err.message);
        setConfirmDeleteId(null);
      },
    });
  }

  return (
    <div className="rounded-md border">
      <Table className="table-fixed text-[10px] sm:text-sm">
        <TableHeader>
          <TableRow>
            <TableHead className="overflow-hidden px-0.5">Type</TableHead>
            <TableHead className="overflow-hidden px-0.5 text-right">
              {isPrincipalFixedIncome ? 'Principal' : 'Quantity'}
            </TableHead>
            <TableHead className="overflow-hidden px-0.5 text-right">Price</TableHead>
            {isTreasury && <TableHead className="overflow-hidden px-0.5 text-right">Rate</TableHead>}
            <TableHead className="overflow-hidden px-0.5 text-right">Date</TableHead>
            <TableHead className="overflow-hidden px-0.5 text-right">Total</TableHead>
            <TableHead className="overflow-hidden px-0.5 text-right">Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {orders.map((order: OrderListItem) => {
            if (editingOrderId === order.id) {
              return (
                <EditOrderRow
                  key={order.id}
                  order={order}
                  investmentId={investmentId}
                  mode={mode}
                  colSpan={colSpan}
                  onCancel={() => setEditingOrderId(null)}
                  onSaved={() => setEditingOrderId(null)}
                />
              );
            }

            if (confirmDeleteId === order.id) {
              return (
                <TableRow key={order.id} className="bg-destructive/5">
                  <TableCell colSpan={colSpan}>
                    <div className="flex items-center justify-between gap-2 px-1">
                      <span className="text-sm text-destructive">
                        Delete this {order.type} order from {formatOrderDate(order.orderDate)}?
                      </span>
                      <div className="flex gap-1">
                        <Button
                          size="sm"
                          variant="destructive"
                          disabled={deleteOrder.isPending}
                          onClick={() => handleDeleteConfirm(order.id)}
                          aria-label="Confirm delete order"
                        >
                          {deleteOrder.isPending ? 'Deleting…' : 'Delete'}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={deleteOrder.isPending}
                          onClick={() => setConfirmDeleteId(null)}
                          aria-label="Cancel delete"
                        >
                          Cancel
                        </Button>
                      </div>
                    </div>
                  </TableCell>
                </TableRow>
              );
            }

            const hasMetadata =
              Boolean(order.code) ||
              Boolean(order.maturityDate) ||
              (isFixedIncome && order.contractedRate !== null && order.contractedRate !== undefined);

            return (
              <React.Fragment key={order.id}>
                <TableRow>
                  <TableCell className="overflow-hidden px-0.5">
                    <span className={`${orderTypeColorClass(order.type)} font-medium`}>
                      {order.type}
                    </span>
                  </TableCell>
                  <TableCell className="overflow-hidden px-0.5 text-right">
                    {order.type === 'SPLIT'
                      ? `×${formatQuantity(parseFloat(order.quantity))}`
                      : isPrincipalFixedIncome
                        ? parseFloat(order.quantity).toFixed(2)
                        : formatQuantity(parseFloat(order.quantity))}
                  </TableCell>
                  <TableCell className="overflow-hidden px-0.5 text-right">
                    {order.type === 'SPLIT' || isPrincipalFixedIncome
                      ? '—'
                      : parseFloat(order.price).toFixed(2)}
                  </TableCell>
                  {isTreasury && (
                    <TableCell className="overflow-hidden px-0.5 text-right">
                      {order.contractedRate !== null && order.contractedRate !== undefined ? (
                        `${parseFloat(order.contractedRate).toFixed(2)}%`
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                  )}
                  <TableCell className="overflow-hidden px-0.5 text-right">
                    {formatOrderDate(order.orderDate)}
                  </TableCell>
                  <TableCell className="overflow-hidden px-0.5 text-right">
                    {order.type === 'SPLIT' ? '—' : computeTotal(order.quantity, order.price)}
                  </TableCell>
                  <TableCell className="overflow-hidden px-0.5 text-right">
                    <div className="flex justify-end gap-0.5">
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 w-7 p-0 sm:h-9 sm:w-9"
                        onClick={() => {
                          setEditingOrderId(order.id);
                          setConfirmDeleteId(null);
                        }}
                        aria-label={`Edit order from ${formatOrderDate(order.orderDate)}`}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 w-7 p-0 sm:h-9 sm:w-9"
                        onClick={() => {
                          setConfirmDeleteId(order.id);
                          setEditingOrderId(null);
                        }}
                        aria-label={`Delete order from ${formatOrderDate(order.orderDate)}`}
                      >
                        <Trash2 className="h-3.5 w-3.5 text-destructive" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
                {hasMetadata && (
                  <TableRow key={`${order.id}-meta`} className="bg-muted/30 hover:bg-muted/40">
                    <TableCell colSpan={colSpan} className="py-1">
                      <div className="flex flex-wrap gap-x-4 gap-y-0.5 pl-2 text-xs text-muted-foreground">
                        {order.code && (
                          <span>
                            {metaLabels.code}: <span className="font-medium text-foreground">{order.code}</span>
                          </span>
                        )}
                        {isFixedIncome && order.contractedRate !== null && order.contractedRate !== undefined && (
                          <span>
                            {metaLabels.rate}:{' '}
                            <span className="font-medium text-foreground">
                              {parseFloat(order.contractedRate).toFixed(2)}%
                            </span>
                          </span>
                        )}
                        {order.maturityDate && (
                          <span>
                            {metaLabels.maturity}:{' '}
                            <span className="font-medium text-foreground">
                              {formatOrderDate(order.maturityDate)}
                            </span>
                          </span>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                )}
                {order.type === 'SELL' &&
                  order.averagePriceAtSell !== null &&
                  (() => {
                    const qty = parseFloat(order.quantity);
                    const sellPrice = parseFloat(order.price);
                    const pm = parseFloat(order.averagePriceAtSell);
                    const totalSold = qty * sellPrice;
                    const totalInvestedAtSell = calculateSellTotalInvested(qty, pm);
                    const profit = calculateSellProfit(totalSold, totalInvestedAtSell);
                    const profitColor =
                      profit === null
                        ? 'text-muted-foreground'
                        : profit > 0
                          ? 'text-green-600 dark:text-green-400'
                          : profit < 0
                            ? 'text-red-600 dark:text-red-400'
                            : 'text-foreground';
                    return (
                      <TableRow key={`${order.id}-sell-detail`} className="bg-muted/30 hover:bg-muted/40">
                        <TableCell colSpan={colSpan} className="py-1">
                          <div className="flex flex-wrap gap-x-4 gap-y-0.5 pl-2 text-xs text-muted-foreground">
                            {!isPrincipalFixedIncome && (
                              <span>
                                PM: <span className="font-medium text-foreground">R$ {pm.toFixed(2)}</span>
                              </span>
                            )}
                            <span>
                              Investido:{' '}
                              <span className="font-medium text-foreground">
                                R$ {totalInvestedAtSell !== null ? totalInvestedAtSell.toFixed(2) : '—'}
                              </span>
                            </span>
                            <span>
                              Vendido: <span className="font-medium text-foreground">R$ {totalSold.toFixed(2)}</span>
                            </span>
                            <span>
                              Lucro:{' '}
                              <span className={`font-semibold ${profitColor}`}>
                                {profit !== null ? `${profit >= 0 ? '+' : ''}R$ ${profit.toFixed(2)}` : '—'}
                              </span>
                            </span>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })()}
              </React.Fragment>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
