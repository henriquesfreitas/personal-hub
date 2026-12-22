import React from 'react';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Check, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { TableCell, TableRow } from '@/components/ui/table';
import { useUpdateOrder } from '@/hooks/useOrders';
import type { OrderListItem } from '@/types/order';
import {
  editOrderSchema,
  FutureOrderDateConfirmDialog,
  isFutureOrderDate,
  orderTypeColorClass,
  parseOptionalNumber,
  type EditOrderFormValues,
  type OrderAssetMode,
} from './order-form-helpers';

interface EditOrderRowProps {
  order: OrderListItem;
  investmentId: string;
  mode: OrderAssetMode;
  colSpan: number;
  onCancel: () => void;
  onSaved: () => void;
}

export function EditOrderRow({
  order,
  investmentId,
  mode,
  colSpan,
  onCancel,
  onSaved,
}: EditOrderRowProps): React.JSX.Element {
  const { isFixedIncome, isPrincipalFixedIncome } = mode;
  const updateOrder = useUpdateOrder(investmentId);
  const [pendingFutureEdit, setPendingFutureEdit] = React.useState<EditOrderFormValues | null>(
    null,
  );
  const initialTotal = (parseFloat(order.quantity) * parseFloat(order.price)).toFixed(2);
  const [receivedAmount, setReceivedAmount] = React.useState<string>(initialTotal);

  const {
    register,
    handleSubmit,
    control,
    watch,
    setValue,
    formState: { errors },
  } = useForm<EditOrderFormValues>({
    resolver: zodResolver(editOrderSchema),
    defaultValues: {
      type: order.type,
      quantity: parseFloat(order.quantity),
      price: parseFloat(order.price),
      orderDate: new Date(`${order.orderDate}T12:00:00`),
      contractedRate:
        order.contractedRate !== null && order.contractedRate !== undefined
          ? parseFloat(order.contractedRate)
          : null,
      code: order.code ?? '',
      maturityDate: order.maturityDate ? new Date(`${order.maturityDate}T12:00:00`) : null,
      averagePriceAtSell:
        order.averagePriceAtSell !== null && order.averagePriceAtSell !== undefined
          ? parseFloat(order.averagePriceAtSell)
          : null,
    },
  });

  const selectedType = watch('type');
  const quantity = watch('quantity');

  React.useEffect(() => {
    if (!isPrincipalFixedIncome) return;
    if (selectedType === 'BUY') {
      setValue('price', 1);
      return;
    }
    if (selectedType === 'SELL' && receivedAmount && quantity > 0) {
      const total = parseFloat(receivedAmount);
      if (!Number.isNaN(total) && total > 0) {
        setValue('price', total / quantity);
      }
    }
  }, [isPrincipalFixedIncome, selectedType, receivedAmount, quantity, setValue]);

  function submitEdit(values: EditOrderFormValues): void {
    const contractedRate =
      values.contractedRate != null && !Number.isNaN(values.contractedRate)
        ? values.contractedRate
        : null;
    const trimmedCode = values.code?.trim();
    const code = trimmedCode ? trimmedCode.toUpperCase() : null;
    const maturityDate =
      values.maturityDate instanceof Date && !Number.isNaN(values.maturityDate.getTime())
        ? values.maturityDate
        : null;

    const {
      code: _rawCode,
      maturityDate: _rawMaturityDate,
      contractedRate: _rawRate,
      averagePriceAtSell: _rawPm,
      ...baseValues
    } = values;

    updateOrder.mutate(
      {
        orderId: order.id,
        data: {
          ...baseValues,
          price: isPrincipalFixedIncome && values.type === 'BUY' ? 1 : values.price,
          contractedRate,
          ...(isFixedIncome
            ? { code, maturityDate: values.type === 'BUY' ? maturityDate : null }
            : {}),
          averagePriceAtSell:
            values.type === 'SELL' ? (values.averagePriceAtSell ?? null) : null,
        },
      },
      {
        onSuccess: () => {
          toast.success('Order updated successfully');
          onSaved();
        },
        onError: (error: Error) => {
          toast.error(error.message);
        },
      },
    );
  }

  function onSubmit(values: EditOrderFormValues): void {
    if (isFutureOrderDate(values.orderDate)) {
      setPendingFutureEdit(values);
      return;
    }
    submitEdit(values);
  }

  function handleConfirmFutureEdit(): void {
    if (!pendingFutureEdit) return;
    const values = pendingFutureEdit;
    setPendingFutureEdit(null);
    submitEdit(values);
  }

  return (
    <TableRow>
      <TableCell colSpan={colSpan}>
        <form onSubmit={handleSubmit(onSubmit)} className="grid gap-2" aria-label="Edit order">
          <div className="grid grid-cols-2 gap-2">
            <div className="grid gap-1">
              <Controller
                name="type"
                control={control}
                render={({ field }) => (
                  <select
                    className={`h-9 w-full rounded-md border border-input bg-transparent px-2 py-1 text-sm font-medium shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring ${orderTypeColorClass(field.value)}`}
                    aria-label="Order type"
                    aria-invalid={!!errors.type}
                    value={field.value}
                    onChange={field.onChange}
                  >
                    <option value="BUY" className="text-green-600">BUY</option>
                    <option value="SELL" className="text-red-600">SELL</option>
                    {!isFixedIncome && (
                      <>
                        <option value="BONUS" className="text-blue-600">BONUS</option>
                        <option value="SPLIT" className="text-purple-600">SPLIT</option>
                      </>
                    )}
                  </select>
                )}
              />
              {errors.type && (
                <p className="text-xs text-destructive" role="alert">{errors.type.message}</p>
              )}
            </div>
            <div className="grid gap-1">
              <Controller
                name="orderDate"
                control={control}
                render={({ field }) => (
                  <Input
                    type="date"
                    aria-label="Order date"
                    aria-invalid={!!errors.orderDate}
                    value={field.value instanceof Date ? field.value.toISOString().slice(0, 10) : ''}
                    onChange={(e) =>
                      field.onChange(e.target.value ? new Date(`${e.target.value}T12:00:00`) : null)
                    }
                  />
                )}
              />
              {errors.orderDate && (
                <p className="text-xs text-destructive" role="alert">{errors.orderDate.message}</p>
              )}
            </div>
          </div>

          {isPrincipalFixedIncome ? (
            <div className={selectedType === 'SELL' ? 'grid grid-cols-2 gap-2' : 'grid gap-2'}>
              <div className="grid gap-1">
                <Input
                  type="number"
                  step="any"
                  placeholder={selectedType === 'SELL' ? 'Redeemed Principal (R$)' : 'Amount Invested (R$)'}
                  aria-label={selectedType === 'SELL' ? 'Redeemed Principal' : 'Amount Invested'}
                  aria-invalid={!!errors.quantity}
                  {...register('quantity', { valueAsNumber: true })}
                />
                {errors.quantity && (
                  <p className="text-xs text-destructive" role="alert">{errors.quantity.message}</p>
                )}
              </div>
              {selectedType === 'SELL' && (
                <div className="grid gap-1">
                  <Input
                    type="number"
                    step="any"
                    placeholder="Amount Received (R$)"
                    aria-label="Amount Received"
                    value={receivedAmount}
                    onChange={(e) => setReceivedAmount(e.target.value)}
                  />
                  {errors.price && (
                    <p className="text-xs text-destructive" role="alert">{errors.price.message}</p>
                  )}
                </div>
              )}
              <input type="hidden" {...register('price', { valueAsNumber: true })} />
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              <div className="grid gap-1">
                <Input
                  type="number"
                  step="any"
                  placeholder="Quantity"
                  aria-label="Quantity"
                  aria-invalid={!!errors.quantity}
                  {...register('quantity', { valueAsNumber: true })}
                />
                {errors.quantity && (
                  <p className="text-xs text-destructive" role="alert">{errors.quantity.message}</p>
                )}
              </div>
              <div className="grid gap-1">
                <Input
                  type="number"
                  step="any"
                  placeholder="Price"
                  aria-label="Price"
                  aria-invalid={!!errors.price}
                  {...register('price', { valueAsNumber: true })}
                />
                {errors.price && (
                  <p className="text-xs text-destructive" role="alert">{errors.price.message}</p>
                )}
              </div>
            </div>
          )}

          {isFixedIncome && (
            <div className={selectedType === 'BUY' ? 'grid grid-cols-2 gap-2' : 'grid gap-2'}>
              <div className="grid gap-1">
                <Input
                  placeholder="Code / Código"
                  aria-label="Code"
                  aria-invalid={!!errors.code}
                  {...register('code')}
                />
                {errors.code && (
                  <p className="text-xs text-destructive" role="alert">{errors.code.message}</p>
                )}
              </div>
              {selectedType === 'BUY' && (
                <div className="grid gap-1">
                  <Controller
                    name="maturityDate"
                    control={control}
                    render={({ field }) => (
                      <Input
                        type="date"
                        aria-label="Maturity date"
                        aria-invalid={!!errors.maturityDate}
                        value={field.value instanceof Date ? field.value.toISOString().slice(0, 10) : ''}
                        onChange={(e) =>
                          field.onChange(e.target.value ? new Date(`${e.target.value}T12:00:00`) : null)
                        }
                      />
                    )}
                  />
                  {errors.maturityDate && (
                    <p className="text-xs text-destructive" role="alert">{errors.maturityDate.message}</p>
                  )}
                </div>
              )}
            </div>
          )}

          {selectedType === 'BUY' && (
            <div className="grid gap-1">
              <Input
                type="number"
                step="0.01"
                placeholder={isFixedIncome ? 'Rate % (e.g. 100.00)' : 'Rate % (e.g. 6.50)'}
                aria-label="Contracted rate"
                aria-invalid={!!errors.contractedRate}
                {...register('contractedRate', { setValueAs: parseOptionalNumber })}
              />
              {errors.contractedRate && (
                <p className="text-xs text-destructive" role="alert">
                  {errors.contractedRate.message}
                </p>
              )}
            </div>
          )}

          {selectedType === 'SELL' && (
            <div className="grid gap-1">
              <Input
                type="number"
                step="any"
                placeholder="PM (preço médio)"
                aria-label="Average price at sell (PM)"
                aria-invalid={!!errors.averagePriceAtSell}
                {...register('averagePriceAtSell', { setValueAs: parseOptionalNumber })}
              />
              {errors.averagePriceAtSell && (
                <p className="text-xs text-destructive" role="alert">
                  {errors.averagePriceAtSell.message}
                </p>
              )}
            </div>
          )}

          <div className="flex justify-end gap-1">
            <Button
              type="submit"
              size="sm"
              variant="ghost"
              disabled={updateOrder.isPending}
              aria-label="Save order"
            >
              <Check className="h-4 w-4 text-green-600" />
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={onCancel}
              aria-label="Cancel edit"
            >
              <X className="h-4 w-4 text-muted-foreground" />
            </Button>
          </div>
          <FutureOrderDateConfirmDialog
            date={pendingFutureEdit?.orderDate ?? null}
            isPending={updateOrder.isPending}
            onCancel={() => setPendingFutureEdit(null)}
            onConfirm={handleConfirmFutureEdit}
          />
        </form>
      </TableCell>
    </TableRow>
  );
}
