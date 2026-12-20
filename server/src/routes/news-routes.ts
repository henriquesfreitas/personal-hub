import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  getClassifiedNewsFeed,
  getFilteredNewsFeed,
  type FeedChannelIdentity,
  type NewsFeedSourceId,
} from '../services/news-feed-service.js';

const sourceSchema = z.enum(['infomoney', 'tecnoblog', 'tudocelular']);

/** Identity derived from the incoming request, used to rebrand the channel head. */
function feedIdentity(req: Request, pathOverride?: string): FeedChannelIdentity {
  const origin = `${req.protocol}://${req.get('host') ?? 'localhost'}`;
  return {
    siteUrl: `${origin}/`,
    selfUrl: new URL(pathOverride ?? req.originalUrl, origin).href,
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
      const xml = await getFilteredNewsFeed({ source }, feedIdentity(req));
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
      const xml = await getFilteredNewsFeed({ source: parsed.data }, feedIdentity(req));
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

    const canonicalFeedPath = source === 'infomoney' ? '/news/feed' : `/news/feed/${source}`;
    try {
      res.set('Cache-Control', 'no-store');
      res.json(await getClassifiedNewsFeed({ source }, feedIdentity(req, canonicalFeedPath)));
    } catch (error) {
      sendFeedError(error, res);
    }
  });

  return router;
}
