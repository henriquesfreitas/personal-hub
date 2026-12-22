import { z } from 'zod';
import { BadRequestError } from '../lib/errors.js';
import type { NewsFeedSourceId } from '../services/news-feed-service.js';

export const newsSourceSchema = z.enum(['infomoney', 'tecnoblog', 'tudocelular']);

/** Parses an optional `?source=` query parameter, defaulting to InfoMoney. */
export function parseOptionalNewsSource(raw: unknown): NewsFeedSourceId {
  if (raw === undefined) return 'infomoney';
  const parsed = newsSourceSchema.safeParse(raw);
  if (!parsed.success) {
    throw new BadRequestError('Unsupported news feed source');
  }
  return parsed.data;
}
