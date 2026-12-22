import React from 'react';
import { z } from 'zod';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useLanguage } from '@/contexts/language-context';
import { formatDateOnly } from '@/lib/format';

export const orderSchema = z
  .object({
    type: z.enum(['BUY', 'SELL', 'BONUS', 'SPLIT']),
    quantity: z.number().positive('Quantity must be greater than 0'),
    price: z.number().min(0, 'Price must be 0 or greater'),
    orderDate: z.date(),
    contractedRate: z
      .number()
      .positive('Rate must be greater than 0')
      .max(999.99, 'Rate must be at most 999.99')
      .nullable()
      .optional(),
    code: z.string().trim().max(50, 'Code must be at most 50 characters').nullable().optional(),
    maturityDate: z.date().nullable().optional(),
  })
  .refine((data) => data.type === 'SPLIT' || data.price > 0, {
    message: 'Price must be greater than 0',
    path: ['price'],
  });

export type OrderFormValues = z.infer<typeof orderSchema>;

export const editOrderSchema = z
  .object({
    type: z.enum(['BUY', 'SELL', 'BONUS', 'SPLIT']),
    quantity: z.number().positive('Quantity must be greater than 0'),
    price: z.number().min(0, 'Price must be 0 or greater'),
    orderDate: z.date(),
    contractedRate: z
      .number()
      .positive('Rate must be greater than 0')
      .max(999.99, 'Rate must be at most 999.99')
      .nullable()
      .optional(),
    code: z.string().trim().max(50, 'Code must be at most 50 characters').nullable().optional(),
    maturityDate: z.date().nullable().optional(),
    averagePriceAtSell: z.number().positive('PM must be greater than 0').nullable().optional(),
  })
  .refine((data) => data.type === 'SPLIT' || data.price > 0, {
    message: 'Price must be greater than 0',
    path: ['price'],
  });

export type EditOrderFormValues = z.infer<typeof editOrderSchema>;

export interface OrderAssetMode {
  isTreasury: boolean;
  isFixedIncome: boolean;
  isPrincipalFixedIncome: boolean;
  isDebenture: boolean;
}

/** Converts empty number inputs to null so optional Zod number fields validate cleanly. */
export function parseOptionalNumber(value: unknown): number | null {
  if (value === '' || value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isNaN(parsed) ? null : parsed;
}

/** Returns today's date as a "YYYY-MM-DD" string using local timezone. */
export function todayISOString(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${String(year)}-${month}-${day}`;
}

/** Returns true when the selected order date is strictly after today in local timezone. */
export function isFutureOrderDate(date: Date): boolean {
  return date.toLocaleDateString('en-CA') > todayISOString();
}

/** Formats an "YYYY-MM-DD" order date as dd/MM/yyyy (pt-BR). */
export function formatOrderDate(dateStr: string): string {
  return formatDateOnly(dateStr, 'pt');
}

/** Computes the order total from decimal string fields. */
export function computeTotal(quantity: string, price: string): string {
  return (parseFloat(quantity) * parseFloat(price)).toFixed(2);
}

/** Returns Tailwind text-color class based on order type. */
export function orderTypeColorClass(type: string): string {
  if (type === 'BUY') return 'text-green-600';
  if (type === 'SELL') return 'text-red-600';
  if (type === 'BONUS') return 'text-blue-600';
  return 'text-purple-600';
}

interface FutureOrderDateConfirmDialogProps {
  date: Date | null;
  isPending: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

/** Confirmation alert shown when the user saves an order dated in the future. */
export function FutureOrderDateConfirmDialog({
  date,
  isPending,
  onCancel,
  onConfirm,
}: FutureOrderDateConfirmDialogProps): React.JSX.Element {
  const { language } = useLanguage();
  const formattedDate = date ? formatOrderDate(date.toLocaleDateString('en-CA')) : '';
  const copy =
    language === 'pt'
      ? {
          title: 'Data da ordem está no futuro',
          description: `A data selecionada (${formattedDate}) está no futuro. Deseja prosseguir mesmo assim?`,
          cancel: 'Cancelar',
          confirm: 'Prosseguir mesmo assim',
        }
      : {
          title: 'Order date is in the future',
          description: `The selected order date (${formattedDate}) is in the future. Do you want to proceed anyway?`,
          cancel: 'Cancel',
          confirm: 'Proceed anyway',
        };

  return (
    <AlertDialog
      open={date !== null}
      onOpenChange={(open) => {
        if (!open && !isPending) onCancel();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{copy.title}</AlertDialogTitle>
          <AlertDialogDescription>{copy.description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isPending} onClick={onCancel}>
            {copy.cancel}
          </AlertDialogCancel>
          <AlertDialogAction disabled={isPending} onClick={onConfirm}>
            {copy.confirm}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
