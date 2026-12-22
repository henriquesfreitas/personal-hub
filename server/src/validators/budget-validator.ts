import { z } from 'zod';
import { isoDateSchema } from '../lib/validation.js';

export const createBudgetSchema = z.object({
  name: z.string().trim().min(1).max(200),
});

export const budgetItemSchema = z.object({
  value: z
    .number()
    .finite()
    .refine((value) => Math.abs(value) < 1e16, 'Value is outside the supported range')
    .refine(
      (value) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-7,
      'Value may have at most two decimal places',
    ),
  itemDate: isoDateSchema,
  description: z.string().trim().max(500).nullable().optional(),
  additionalInfo: z.string().trim().max(2000).nullable().optional(),
  isPaid: z.boolean().optional().default(false),
});

export type CreateBudgetInput = z.infer<typeof createBudgetSchema>;
export type BudgetItemInput = z.infer<typeof budgetItemSchema>;
