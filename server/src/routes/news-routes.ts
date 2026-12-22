import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  getClassifiedNewsFeed,
  getFilteredNewsFeed,
  type FeedChannelIdentity,
  type NewsFeedSourceId,
} from '../services/news-feed-service.js';

const sourceSchema = z.enum(['infomoney', 'tecnoblog', 'tudocelular']);

/**
 * Derives the canonical public origin from server configuration (`CORS_ORIGIN` or `DOMAIN`)
 * rather than trusting the raw incoming `Host` header, preventing Host header poisoning of
 * RSS `<link>` and `<atom:link rel="self">` metadata.
 */
function resolveConfiguredOrigin(): string {
  const rawCorsOrigin = process.env['CORS_ORIGIN']?.trim();
  if (rawCorsOrigin) {
    try {
      return new URL(rawCorsOrigin).origin;
    } catch {
      // Fall through to DOMAIN / default localhost origin.
    }
  }
  const rawDomain = process.env['DOMAIN']?.trim();
  if (rawDomain) {
    try {
      const candidate = /^https?:\/\//i.test(rawDomain) ? rawDomain : `https://${rawDomain}`;
      return new URL(candidate).origin;
    } catch {
      // Fall through to default localhost origin.
    }
  }
  return 'http://localhost:3000';
}

function canonicalFeedPath(source: NewsFeedSourceId, explicitSlug = false): string {
  if (!explicitSlug && source === 'infomoney') {
    return '/news/feed';
  }
  return `/news/feed/${source}`;
}

/** Identity derived from configured origin and validated feed path, used to rebrand the channel head. */
function feedIdentity(feedPath: string): FeedChannelIdentity {
  const origin = resolveConfiguredOrigin();
  return {
    siteUrl: `${origin}/`,
    selfUrl: new URL(feedPath, origin).href,
  };
}

function sendFeedError(error: unknown, res: Response): void {
  console.error(
    JSON.stringify({
      level: 'error',
      message: 'Failed to load the news feed',
      error: error instanceof Error ? error.message : String(error),
    }),
  );
  res.status(502).json({ error: 'Unable to load the news feed' });
}

function parseOptionalSource(raw: unknown): NewsFeedSourceId | null {
  if (raw === undefined) return 'infomoney';
  const parsed = sourceSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/**
 * Public RSS feed routes (no authentication required so feed readers like
 * Feedly can poll them directly).
 *
 * - GET /news/feed             -> InfoMoney (default, or ?source=infomoney|tecnoblog)
 * - GET /news/feed/:source     -> Explicit source feed (/news/feed/infomoney, /news/feed/tecnoblog)
 */
export function createPublicNewsFeedRouter(): Router {
  const router = Router();

  router.get('/news/feed', async (req: Request, res: Response) => {
    const source = parseOptionalSource(req.query['source']);
    if (!source) {
      res.status(400).json({ error: 'Unsupported news feed source' });
      return;
    }

    try {
      const xml = await getFilteredNewsFeed({ source }, feedIdentity(canonicalFeedPath(source)));
      res.set('Content-Type', 'application/rss+xml; charset=utf-8');
      res.set('Cache-Control', 'no-store');
      res.send(xml);
    } catch (error) {
      sendFeedError(error, res);
    }
  });

  router.get('/news/feed/:source', async (req: Request, res: Response) => {
    const parsed = sourceSchema.safeParse(req.params['source']);
    if (!parsed.success) {
      res.status(404).json({ error: 'News feed source not found' });
      return;
    }

    try {
      const xml = await getFilteredNewsFeed(
        { source: parsed.data },
        feedIdentity(canonicalFeedPath(parsed.data, true)),
      );
      res.set('Content-Type', 'application/rss+xml; charset=utf-8');
      res.set('Cache-Control', 'no-store');
      res.send(xml);
    } catch (error) {
      sendFeedError(error, res);
    }
  });

  return router;
}

/**
 * Admin-only JSON news routes (mounted under /api after authMiddleware and
 * requirePermission('ADMIN')).
 */
export function createNewsApiRouter(): Router {
  const router = Router();

  router.get('/news', async (req: Request, res: Response) => {
    const source = parseOptionalSource(req.query['source']);
    if (!source) {
      res.status(400).json({ error: 'Unsupported news feed source' });
      return;
    }

    const feedPath = canonicalFeedPath(source);
    try {
      res.set('Cache-Control', 'no-store');
      res.json(await getClassifiedNewsFeed({ source }, feedIdentity(feedPath)));
    } catch (error) {
      sendFeedError(error, res);
    }
  });

  return router;
}
