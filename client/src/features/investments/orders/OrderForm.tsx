import React from 'react';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useCreateOrder } from '@/hooks/useOrders';
import {
  FutureOrderDateConfirmDialog,
  isFutureOrderDate,
  orderSchema,
  orderTypeColorClass,
  parseOptionalNumber,
  todayISOString,
  type OrderAssetMode,
  type OrderFormValues,
} from './order-form-helpers';

interface OrderFormProps {
  investmentId: string;
  mode: OrderAssetMode;
  onSuccess: () => void;
}

export function OrderForm({ investmentId, mode, onSuccess }: OrderFormProps): React.JSX.Element {
  const { isTreasury, isFixedIncome, isPrincipalFixedIncome, isDebenture } = mode;
  const usesTotalDerivedPrice = isTreasury || isDebenture;

  const createOrder = useCreateOrder(investmentId);
  const [totalAmount, setTotalAmount] = React.useState<string>('');
  const [pendingFutureOrder, setPendingFutureOrder] = React.useState<OrderFormValues | null>(null);

  const {
    register,
    handleSubmit,
    reset,
    control,
    watch,
    setValue,
    formState: { errors },
  } = useForm<OrderFormValues>({
    resolver: zodResolver(orderSchema),
    defaultValues: {
      type: 'BUY',
      price: isPrincipalFixedIncome ? 1 : (undefined as unknown as number),
      orderDate: new Date(`${todayISOString()}T12:00:00`),
      code: '',
      maturityDate: null,
    },
  });

  const selectedType = watch('type');
  const quantity = watch('quantity');

  React.useEffect(() => {
    if (selectedType === 'SPLIT') {
      setValue('price', 0);
      return;
    }
    if (isPrincipalFixedIncome && selectedType === 'BUY') {
      setValue('price', 1);
      return;
    }
    if (
      (usesTotalDerivedPrice || (isPrincipalFixedIncome && selectedType === 'SELL')) &&
      totalAmount &&
      quantity > 0
    ) {
      const total = parseFloat(totalAmount);
      if (!Number.isNaN(total) && total > 0) {
        setValue('price', total / quantity);
      }
    }
  }, [selectedType, isPrincipalFixedIncome, usesTotalDerivedPrice, totalAmount, quantity, setValue]);

  function submitOrder(values: OrderFormValues): void {
    const payload =
      values.type === 'SPLIT'
        ? { ...values, price: 0 }
        : isPrincipalFixedIncome && values.type === 'BUY'
          ? { ...values, price: 1 }
          : values;

    const { contractedRate, code, maturityDate, ...orderValues } = payload;
    const trimmedCode = code?.trim();
    const sanitized = {
      ...orderValues,
      ...(contractedRate != null && !Number.isNaN(contractedRate) ? { contractedRate } : {}),
      ...(trimmedCode ? { code: trimmedCode.toUpperCase() } : {}),
      ...(maturityDate instanceof Date && !Number.isNaN(maturityDate.getTime())
        ? { maturityDate }
        : {}),
    };

    createOrder.mutate(sanitized, {
      onSuccess: () => {
        toast.success('Order added successfully');
        reset({
          type: 'BUY',
          quantity: undefined as unknown as number,
          price: isPrincipalFixedIncome ? 1 : (undefined as unknown as number),
          contractedRate: undefined,
          code: '',
          maturityDate: null,
          orderDate: new Date(`${todayISOString()}T12:00:00`),
        });
        setTotalAmount('');
        onSuccess();
      },
      onError: (error: Error) => {
        toast.error(error.message);
      },
    });
  }

  function onSubmit(values: OrderFormValues): void {
    if (isFutureOrderDate(values.orderDate)) {
      setPendingFutureOrder(values);
      return;
    }
    submitOrder(values);
  }

  function handleConfirmFutureOrder(): void {
    if (!pendingFutureOrder) return;
    const values = pendingFutureOrder;
    setPendingFutureOrder(null);
    submitOrder(values);
  }

  const quantityLabel =
    selectedType === 'SPLIT'
      ? 'Factor (e.g. 2 for 2:1)'
      : isPrincipalFixedIncome
        ? selectedType === 'SELL'
          ? 'Redeemed Principal (R$)'
          : 'Amount Invested (R$)'
        : 'Quantity';

  const quantityPlaceholder =
    selectedType === 'SPLIT'
      ? '2'
      : isPrincipalFixedIncome
        ? '2000.00'
        : isTreasury
          ? '1.23'
          : isDebenture
            ? '2'
            : '100';

  const needsHiddenPrice = usesTotalDerivedPrice || isPrincipalFixedIncome;

  return (
    <form onSubmit={(e) => { void handleSubmit(onSubmit)(e); }} className="grid gap-4">
      <div className="grid gap-1.5">
        <Label htmlFor="order-type">Type</Label>
        <Controller
          name="type"
          control={control}
          render={({ field }) => (
            <select
              id="order-type"
              className={`flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm font-medium shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 ${orderTypeColorClass(field.value)}`}
              aria-invalid={!!errors.type}
              value={field.value}
              onChange={(e) => {
                field.onChange(e);
                setTotalAmount('');
              }}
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
          <p className="text-xs text-destructive" role="alert">
            {errors.type.message}
          </p>
        )}
      </div>

      <div className="grid gap-1.5">
        <Label htmlFor="order-quantity">{quantityLabel}</Label>
        <Input
          id="order-quantity"
          type="number"
          step="any"
          placeholder={quantityPlaceholder}
          aria-invalid={!!errors.quantity}
          {...register('quantity', { valueAsNumber: true })}
        />
        {errors.quantity && (
          <p className="text-xs text-destructive" role="alert">
            {errors.quantity.message}
          </p>
        )}
      </div>

      {isPrincipalFixedIncome && selectedType === 'SELL' && (
        <div className="grid gap-1.5">
          <Label htmlFor="order-received">Amount Received (R$)</Label>
          <Input
            id="order-received"
            type="number"
            step="any"
            placeholder="2400.00"
            value={totalAmount}
            onChange={(e) => { setTotalAmount(e.target.value); }}
          />
          {totalAmount && quantity > 0 && !Number.isNaN(parseFloat(totalAmount)) && (
            <p className="text-xs text-muted-foreground">
              Realized return: R$ {(parseFloat(totalAmount) - quantity).toFixed(2)}
            </p>
          )}
          {errors.price && (
            <p className="text-xs text-destructive" role="alert">
              {errors.price.message}
            </p>
          )}
        </div>
      )}

      {usesTotalDerivedPrice && selectedType !== 'SPLIT' && (
        <div className="grid gap-1.5">
          <Label htmlFor="order-total">
            {selectedType === 'SELL' ? 'Total Received (R$)' : 'Total Invested (R$)'}
          </Label>
          <Input
            id="order-total"
            type="number"
            step="any"
            placeholder="5000.00"
            value={totalAmount}
            onChange={(e) => { setTotalAmount(e.target.value); }}
          />
          {totalAmount && quantity > 0 && !Number.isNaN(parseFloat(totalAmount)) && (
            <p className="text-xs text-muted-foreground">
              Unit price: R$ {(parseFloat(totalAmount) / quantity).toFixed(2)}
            </p>
          )}
          {errors.price && (
            <p className="text-xs text-destructive" role="alert">
              {errors.price.message}
            </p>
          )}
        </div>
      )}

      {!usesTotalDerivedPrice && !isPrincipalFixedIncome && selectedType !== 'SPLIT' && (
        <div className="grid gap-1.5">
          <Label htmlFor="order-price">Unit Price (R$)</Label>
          <Input
            id="order-price"
            type="number"
            step="any"
            placeholder="28.50"
            aria-invalid={!!errors.price}
            {...register('price', { valueAsNumber: true })}
          />
          {errors.price && (
            <p className="text-xs text-destructive" role="alert">
              {errors.price.message}
            </p>
          )}
        </div>
      )}

      {needsHiddenPrice && <input type="hidden" {...register('price', { valueAsNumber: true })} />}

      {isFixedIncome && (
        <div className="grid gap-1.5">
          <Label htmlFor="order-code">
            Code / Código <span className="font-normal text-muted-foreground">(optional)</span>
          </Label>
          <Input
            id="order-code"
            placeholder={isDebenture ? 'PETR17' : 'CDB52675207'}
            aria-invalid={!!errors.code}
            {...register('code')}
          />
          {errors.code && (
            <p className="text-xs text-destructive" role="alert">
              {errors.code.message}
            </p>
          )}
        </div>
      )}

      {(isTreasury || isFixedIncome) && selectedType === 'BUY' && (
        <div className="grid gap-1.5">
          <Label htmlFor="order-rate">
            Contracted Rate (%) <span className="font-normal text-muted-foreground">(optional)</span>
          </Label>
          <Input
            id="order-rate"
            type="number"
            step="0.01"
            placeholder={isFixedIncome ? '100.00' : '6.50'}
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

      {isFixedIncome && selectedType === 'BUY' && (
        <div className="grid gap-1.5">
          <Label htmlFor="order-maturity-date">
            Maturity Date <span className="font-normal text-muted-foreground">(optional)</span>
          </Label>
          <Controller
            name="maturityDate"
            control={control}
            render={({ field }) => (
              <Input
                id="order-maturity-date"
                type="date"
                aria-invalid={!!errors.maturityDate}
                value={field.value instanceof Date ? field.value.toISOString().slice(0, 10) : ''}
                onChange={(e) => { field.onChange(e.target.value ? new Date(`${e.target.value}T12:00:00`) : null); }
                }
              />
            )}
          />
          {errors.maturityDate && (
            <p className="text-xs text-destructive" role="alert">
              {errors.maturityDate.message}
            </p>
          )}
        </div>
      )}

      <div className="grid gap-1.5">
        <Label htmlFor="order-date">Order Date</Label>
        <Controller
          name="orderDate"
          control={control}
          render={({ field }) => (
            <Input
              id="order-date"
              type="date"
              aria-invalid={!!errors.orderDate}
              value={field.value instanceof Date ? field.value.toISOString().slice(0, 10) : ''}
              onChange={(e) => { field.onChange(e.target.value ? new Date(`${e.target.value}T12:00:00`) : null); }
              }
            />
          )}
        />
        {errors.orderDate && (
          <p className="text-xs text-destructive" role="alert">
            {errors.orderDate.message}
          </p>
        )}
      </div>

      <Button type="submit" disabled={createOrder.isPending}>
        {createOrder.isPending ? 'Adding…' : 'Add Order'}
      </Button>
      <FutureOrderDateConfirmDialog
        date={pendingFutureOrder?.orderDate ?? null}
        isPending={createOrder.isPending}
        onCancel={() => { setPendingFutureOrder(null); }}
        onConfirm={handleConfirmFutureOrder}
      />
    </form>
  );
}
