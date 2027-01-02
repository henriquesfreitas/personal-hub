import { z } from 'zod';
import { flattenZodErrors, isoDateSchema } from '../lib/validation.js';
import { stockTickerSchema } from './investment-validator.js';
import type {
  ApproveCorporateEventInput,
  CorporateEventStatus,
  CorporateEventSuggestedAction,
  CorporateEventUpdateEntry,
} from '../types/corporate-event.js';

export const CORPORATE_EVENT_TYPES = [
  'SPLIT',
  'REVERSE_SPLIT',
  'BONUS',
  'INCORPORATION',
  'TICKER_CHANGE',
  'VOTING',
  'MATERIAL_FACT',
  'SUBSCRIPTION',
  'SPIN_OFF',
  'OPA_DELISTING',
  'AMORTIZATION',
  'OTHER',
] as const;

export const CORPORATE_EVENT_STATUSES = ['PENDING', 'APPROVED', 'DISMISSED'] as const;

export const CORPORATE_EVENT_ACTION_SEVERITIES = ['HIGH', 'MEDIUM', 'LOW'] as const;

export const CORPORATE_EVENT_STOCK_CHANGE_LIKELIHOODS = [
  'LIKELY',
  'POSSIBLE',
  'UNLIKELY',
] as const;

const isoDateString = isoDateSchema;

export const corporateEventSuggestedActionSchema = z.object({
  applyOrder: z.boolean().default(false),
  orderType: z.enum(['SPLIT', 'BONUS']).nullable().default(null),
  splitFactor: z.number().positive().nullable().default(null),
  bonusRatio: z.number().positive().nullable().default(null),
  bonusQuantity: z.number().positive().nullable().default(null),
  bonusUnitCost: z.number().positive().nullable().default(null),
  orderDate: isoDateString.nullable().default(null),
  adjustTargets: z.boolean().default(false),
  targetFactor: z.number().positive().nullable().default(null),
  renameTicker: z.boolean().default(false),
  newTicker: stockTickerSchema.nullable().default(null),
  suggestedComment: z.string().trim().max(10000).default(''),
  importanceReason: z.string().trim().max(500).nullable().default(null),
  actionSeverity: z.enum(CORPORATE_EVENT_ACTION_SEVERITIES).nullable().optional().default(null),
  actionSummary: z.string().trim().max(500).nullable().optional().default(null),
  stockChangeLikelihood: z
    .enum(CORPORATE_EVENT_STOCK_CHANGE_LIKELIHOODS)
    .nullable()
    .optional()
    .default(null),
  stockChangeSummary: z.string().trim().max(400).nullable().optional().default(null),
  alreadyAppliedOrderId: z.string().nullable().default(null),
  alreadyAppliedOrderSummary: z.string().max(300).nullable().default(null),
});

export function parseCorporateEventSuggestedAction(
  raw: unknown,
): CorporateEventSuggestedAction | null {
  if (raw === null || raw === undefined) return null;
  const parsed = corporateEventSuggestedActionSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export const corporateEventUpdateEntrySchema = z.object({
  fingerprint: z.string().trim().min(1).max(255),
  date: isoDateString.nullable().default(null),
  title: z.string().trim().min(1).max(300),
  summary: z.string().trim().max(600).default(''),
  sourceName: z.string().trim().min(1).max(100),
  sourceUrl: z.string().trim().max(1000).nullable().default(null),
  recordedAt: z.string().trim().min(1).max(60),
});

export function parseCorporateEventUpdates(raw: unknown): CorporateEventUpdateEntry[] {
  if (!Array.isArray(raw)) return [];
  const parsed: CorporateEventUpdateEntry[] = [];
  for (const item of raw) {
    const result = corporateEventUpdateEntrySchema.safeParse(item);
    if (result.success) {
      parsed.push(result.data);
    }
  }
  return parsed;
}

export const approveCorporateEventSchema = z
  .object({
    applyOrder: z.boolean(),
    orderType: z.enum(['SPLIT', 'BONUS']).nullable().optional(),
    orderQuantity: z.number().positive('orderQuantity must be greater than 0').nullable().optional(),
    orderPrice: z.number().min(0, 'orderPrice must be 0 or greater').nullable().optional(),
    orderDate: isoDateString.nullable().optional(),
    adjustTargets: z.boolean(),
    targetFactor: z.number().positive('targetFactor must be greater than 0').nullable().optional(),
    renameTicker: z.boolean(),
    newTicker: z
      .preprocess(
        (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
        stockTickerSchema.nullable().optional(),
      ),
    addComment: z.boolean(),
    commentContent: z
      .preprocess(
        (v) => (typeof v === 'string' ? v.trim() : v),
        z.string().max(10000, 'commentContent must be at most 10000 characters').nullable().optional(),
      ),
  })
  .superRefine((data, ctx) => {
    if (data.applyOrder) {
      if (!data.orderType) {
        ctx.addIssue({
          code: 'custom',
          message: 'orderType is required when applyOrder is true',
          path: ['orderType'],
        });
      }
      if (data.orderQuantity == null || data.orderQuantity <= 0) {
        ctx.addIssue({
          code: 'custom',
          message: 'orderQuantity must be greater than 0 when applyOrder is true',
          path: ['orderQuantity'],
        });
      }
      if (!data.orderDate) {
        ctx.addIssue({
          code: 'custom',
          message: 'orderDate is required when applyOrder is true',
          path: ['orderDate'],
        });
      }
      if (data.orderType === 'SPLIT' && data.orderPrice != null && data.orderPrice !== 0) {
        ctx.addIssue({
          code: 'custom',
          message: 'orderPrice must be 0 for SPLIT orders',
          path: ['orderPrice'],
        });
      }
      if (data.orderType === 'BONUS' && (data.orderPrice == null || data.orderPrice <= 0)) {
        ctx.addIssue({
          code: 'custom',
          message: 'orderPrice must be greater than 0 for BONUS orders (IRPF attributed unit cost)',
          path: ['orderPrice'],
        });
      }
    }

    if (data.adjustTargets && (data.targetFactor == null || data.targetFactor <= 0)) {
      ctx.addIssue({
        code: 'custom',
        message: 'targetFactor must be greater than 0 when adjustTargets is true',
        path: ['targetFactor'],
      });
    }

    if (data.renameTicker && !data.newTicker) {
      ctx.addIssue({
        code: 'custom',
        message: 'newTicker is required when renameTicker is true',
        path: ['newTicker'],
      });
    }

    if (data.addComment && (!data.commentContent || data.commentContent.length === 0)) {
      ctx.addIssue({
        code: 'custom',
        message: 'commentContent must be 1–10000 characters when addComment is true',
        path: ['commentContent'],
      });
    }
  });

export function validateApproveCorporateEventInput(raw: unknown):
  | { success: true; data: ApproveCorporateEventInput }
  | { success: false; errors: Record<string, string[]> } {
  const parsed = approveCorporateEventSchema.safeParse(raw);
  if (parsed.success) {
    return {
      success: true,
      data: {
        ...parsed.data,
        orderPrice:
          parsed.data.applyOrder && parsed.data.orderType === 'SPLIT'
            ? 0
            : parsed.data.orderPrice,
      },
    };
  }

  return { success: false, errors: flattenZodErrors(parsed.error) };
}

export const listCorporateEventsQuerySchema = z.object({
  status: z.enum(['ALL', ...CORPORATE_EVENT_STATUSES]).default('ALL'),
  investmentId: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

export interface ListCorporateEventsQuery {
  status: 'ALL' | CorporateEventStatus;
  investmentId?: string | undefined;
  limit: number;
}

export function validateListCorporateEventsQuery(raw: unknown):
  | { success: true; data: ListCorporateEventsQuery }
  | { success: false; errors: Record<string, string[]> } {
  const parsed = listCorporateEventsQuerySchema.safeParse(raw);
  if (parsed.success) {
    return { success: true, data: parsed.data };
  }
  return { success: false, errors: flattenZodErrors(parsed.error) };
}
