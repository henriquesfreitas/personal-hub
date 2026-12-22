import { z } from 'zod';
import { isoDateSchema, yearMonthSchema } from '../lib/validation.js';

export const createBillSchema = z
  .object({
    amount: z.number().finite().positive(),
    type: z.enum(['INTERNET', 'CLEANING', 'CONDOMINIO', 'ENERGY', 'CARD', 'OTHER', 'RECEIVED']),
    detail: z.string().trim().max(500).nullable().optional(),
    billMonth: yearMonthSchema,
    billDate: isoDateSchema.optional(),
    paidBy: z.enum(['HENRIQUE', 'AMANDA']).nullable().optional(),
    responsibleBy: z.enum(['HENRIQUE', 'AMANDA']).nullable().optional(),
    isPaid: z.boolean(),
  })
  .refine(
    (data) =>
      data.type === 'RECEIVED' ||
      !data.responsibleBy ||
      (Boolean(data.paidBy) && data.paidBy !== data.responsibleBy),
    {
      path: ['responsibleBy'],
      message:
        'For a full responsibility bill, select a payer and choose a different responsible person.',
    },
  )
  .refine((data) => !data.billDate || data.billDate.slice(0, 7) === data.billMonth, {
    path: ['billDate'],
    message: 'The specific date must belong to the selected month.',
  });

export const updatePaidSchema = z.object({ isPaid: z.boolean() });
export const settlementPaidSchema = z.object({ settlementPaid: z.boolean() });
export { yearMonthSchema };

export type BillMutationInput = z.infer<typeof createBillSchema>;
