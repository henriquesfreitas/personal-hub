import { z } from 'zod';
import { flattenZodErrors } from '../lib/validation.js';
import type { PortfolioCommentInput } from '../types/portfolio-comment.js';

export const portfolioCommentSchema = z.object({
  content: z.string().trim().min(1, 'comment must not be empty').max(10000, 'comment must be at most 10000 characters'),
});

export function validatePortfolioCommentInput(raw: unknown):
  | { success: true; data: PortfolioCommentInput }
  | { success: false; errors: Record<string, string[]> } {
  const parsed = portfolioCommentSchema.safeParse(raw);
  if (parsed.success) return { success: true, data: parsed.data };
  return { success: false, errors: flattenZodErrors(parsed.error) };
}
