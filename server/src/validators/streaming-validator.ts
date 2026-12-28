import { z } from 'zod';
import { validateImdbWatchlistUrl } from '../services/streaming/imdb-watchlist-service.js';

const MAX_CSV_BYTES = 5 * 1024 * 1024;

export const listStreamingTitlesQuerySchema = z.object({
  view: z.enum(['CATALOG', 'WATCHLIST']).optional().default('CATALOG'),
  platform: z.enum(['ALL', 'HBO_MAX', 'GLOBOPLAY']).optional().default('ALL'),
  mediaType: z.enum(['ALL', 'MOVIE', 'SERIES', 'NOVELA']).optional().default('ALL'),
  viewed: z.enum(['UNVIEWED', 'VIEWED', 'ALL']).optional().default('UNVIEWED'),
  watchlistOnly: z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => value === 'true'),
  availableOnly: z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => value === 'true'),
  minRating: z.coerce.number().min(0).max(10).optional(),
  minVotes: z.coerce.number().int().min(0).max(100_000_000).optional(),
  genre: z.string().trim().max(80).optional(),
  search: z.string().trim().max(200).optional(),
  sortBy: z
    .enum(['RATING_DESC', 'VOTES_DESC', 'YEAR_DESC', 'TITLE_ASC', 'WATCHLIST_POS'])
    .optional()
    .default('RATING_DESC'),
  page: z.coerce.number().int().min(1).max(10_000).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).optional().default(24),
});

export const updateStreamingTitleSchema = z
  .object({
    isViewed: z.boolean().optional(),
    notes: z.string().trim().max(2000).nullable().optional(),
  })
  .refine((data) => data.isViewed !== undefined || data.notes !== undefined, {
    message: 'At least one updatable field must be provided',
  });

export const updateStreamingConfigSchema = z
  .object({
    imdbWatchlistUrl: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .superRefine((value, ctx) => {
        try {
          validateImdbWatchlistUrl(value);
        } catch (error: unknown) {
          ctx.addIssue({
            code: 'custom',
            message: error instanceof Error ? error.message : 'Invalid IMDb watchlist URL',
          });
        }
      })
      .optional(),
    watchlistAutoSyncEnabled: z.boolean().optional(),
    minImdbRating: z.number().min(0).max(10).optional(),
  })
  .refine(
    (data) =>
      data.imdbWatchlistUrl !== undefined ||
      data.watchlistAutoSyncEnabled !== undefined ||
      data.minImdbRating !== undefined,
    { message: 'At least one config field must be provided' },
  );

export const triggerStreamingSyncSchema = z
  .object({
    scope: z.enum(['ALL', 'CATALOG', 'WATCHLIST']).optional().default('ALL'),
  })
  .optional()
  .default({ scope: 'ALL' });

export const importWatchlistCsvSchema = z.object({
  csvText: z
    .string()
    .min(1, 'CSV content is required')
    .refine((value) => Buffer.byteLength(value, 'utf8') <= MAX_CSV_BYTES, {
      message: 'CSV file must be 5 MB or smaller',
    }),
  lookupAvailability: z.boolean().optional().default(true),
});

export const dismissWatchlistNotificationsSchema = z
  .object({
    titleIds: z.array(z.uuid()).min(1).max(200).optional(),
  })
  .optional()
  .default({});

export type ListStreamingTitlesQuery = z.infer<typeof listStreamingTitlesQuerySchema>;
export type UpdateStreamingTitleInput = z.infer<typeof updateStreamingTitleSchema>;
export type UpdateStreamingConfigInput = z.infer<typeof updateStreamingConfigSchema>;
export type TriggerStreamingSyncInput = z.infer<typeof triggerStreamingSyncSchema>;
export type ImportWatchlistCsvInput = z.infer<typeof importWatchlistCsvSchema>;
export type DismissWatchlistNotificationsInput = z.infer<
  typeof dismissWatchlistNotificationsSchema
>;
