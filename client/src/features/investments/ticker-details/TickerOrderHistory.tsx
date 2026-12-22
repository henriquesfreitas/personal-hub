import React, { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useOrders } from '@/hooks/useOrders';
import { formatCurrency, formatDateOnly } from '@/lib/format';
import type { OrderListItem } from '@/types/order';

export function TickerOrderHistory({
  investmentId,
  ticker,
}: {
  investmentId: string;
  ticker: string;
}): React.JSX.Element {
  const [isExpanded, setIsExpanded] = useState(false);
  const [showAllOrders, setShowAllOrders] = useState(false);
  const { data: orders, isLoading, isError } = useOrders(investmentId, isExpanded);

  return (
    <section className="grid gap-2">
      <Button
        type="button"
        variant="outline"
        className="flex w-full justify-between"
        aria-expanded={isExpanded}
        onClick={() => { setIsExpanded((expanded) => !expanded); }}
      >
        <span>Order History — {ticker}</span>
        {isExpanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
      </Button>
      {isExpanded &&
        (isLoading ? (
          <p className="py-3 text-center text-sm text-muted-foreground">Loading orders…</p>
        ) : isError ? (
          <p className="py-3 text-center text-sm text-destructive" role="alert">
            Could not load orders.
          </p>
        ) : !orders?.length ? (
          <p className="py-3 text-center text-sm text-muted-foreground">No orders recorded yet.</p>
        ) : (
          <>
            <div className="rounded-md border">
              <Table className="min-w-[480px]">
                <TableHeader>
                  <TableRow>
                    <TableHead>Type</TableHead>
                    <TableHead className="text-right">Quantity</TableHead>
                    <TableHead className="text-right">Price (R$)</TableHead>
                    <TableHead className="text-right">Date</TableHead>
                    <TableHead className="text-right">Total (R$)</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {orders.slice(0, showAllOrders ? orders.length : 5).map((order: OrderListItem) => (
                    <TableRow key={order.id}>
                      <TableCell className="font-medium">{order.type}</TableCell>
                      <TableCell className="text-right">
                        {Number(order.quantity).toLocaleString('pt-BR')}
                      </TableCell>
                      <TableCell className="text-right">
                        {order.type === 'SPLIT' ? '—' : Number(order.price).toFixed(2)}
                      </TableCell>
                      <TableCell className="text-right">{formatDateOnly(order.orderDate, 'pt')}</TableCell>
                      <TableCell className="text-right">
                        {order.type === 'SPLIT'
                          ? '—'
                          : formatCurrency(Number(order.quantity) * Number(order.price), 'pt')}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            {orders.length > 5 && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="justify-self-center"
                onClick={() => { setShowAllOrders((value) => !value); }}
              >
                {showAllOrders ? 'Show less' : 'Show all orders'}
              </Button>
            )}
          </>
        ))}
    </section>
  );
}
