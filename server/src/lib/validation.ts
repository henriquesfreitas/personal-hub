import { z } from 'zod';
import { BadRequestError } from './errors.js';

/** Converts a ZodError into the unified field -> messages map returned on HTTP 400. */
export function flattenZodErrors(error: z.ZodError): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  for (const issue of error.issues) {
    const field = issue.path.join('.') || '_root';
    (errors[field] ??= []).push(issue.message);
  }
  return errors;
}

/** Validates input with a Zod schema or throws a BadRequestError with unified details. */
export function parseOrThrow<T>(
  schema: z.ZodType<T>,
  raw: unknown,
  errorMessage = 'Validation failed',
): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new BadRequestError(errorMessage, flattenZodErrors(parsed.error));
  }
  return parsed.data;
}

/** Strict Zod v4 UUID schema for path/query IDs. */
export const uuidSchema = z.uuid('Invalid ID format');

/** Validates a route path parameter as a UUID or throws BadRequestError. */
export function parseUuidParam(value: unknown, label = 'id'): string {
  const parsed = uuidSchema.safeParse(value);
  if (!parsed.success) {
    throw new BadRequestError(`Invalid ${label} format`, {
      [label]: [`${label} must be a valid UUID`],
    });
  }
  return parsed.data;
}

/** Strict Zod v4 calendar ISO date (YYYY-MM-DD). */
export const isoDateSchema = z.iso.date('date must be in YYYY-MM-DD format');

/** Optional/nullable ISO date string that normalizes invalid/empty values to null (e.g. LLM output). */
export const nullableIsoDateTransform = z
  .string()
  .nullable()
  .optional()
  .transform((value) => {
    if (!value) return null;
    const trimmed = value.trim();
    return isoDateSchema.safeParse(trimmed).success ? trimmed : null;
  });

/** Strict YYYY-MM month format schema. */
export const yearMonthSchema = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Month must use YYYY-MM format');
