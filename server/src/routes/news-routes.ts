import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { BadGatewayError, BadRequestError, NotFoundError } from '../lib/errors.js';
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

function toFeedError(error: unknown): BadGatewayError {
  const err = new BadGatewayError('Unable to load the news feed');
  if (error instanceof Error) {
    err.cause = error;
  }
  return err;
}

function parseOptionalSource(raw: unknown): NewsFeedSourceId {
  if (raw === undefined) return 'infomoney';
  const parsed = sourceSchema.safeParse(raw);
  if (!parsed.success) {
    throw new BadRequestError('Unsupported news feed source');
  }
  return parsed.data;
}

/**
 * Public RSS feed routes (no authentication required so feed readers like
 * Feedly can poll them directly).
 */
export function createPublicNewsFeedRouter(): Router {
  const router = Router();

  router.get('/news/feed', async (req: Request, res: Response) => {
    const source = parseOptionalSource(req.query['source']);
    try {
      const xml = await getFilteredNewsFeed({ source }, feedIdentity(canonicalFeedPath(source)));
      res.set('Content-Type', 'application/rss+xml; charset=utf-8');
      res.set('Cache-Control', 'no-store');
      res.send(xml);
    } catch (error) {
      throw toFeedError(error);
    }
  });

  router.get('/news/feed/:source', async (req: Request, res: Response) => {
    const parsed = sourceSchema.safeParse(req.params['source']);
    if (!parsed.success) {
      throw new NotFoundError('News feed source not found');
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
      throw toFeedError(error);
    }
  });

  return router;
}

/**
 * Admin-only JSON news routes mounted at `/api/news` behind `requirePermission('ADMIN')`.
 */
export function createNewsApiRouter(): Router {
  const router = Router();

  router.get('/', async (req: Request, res: Response) => {
    const source = parseOptionalSource(req.query['source']);
    const feedPath = canonicalFeedPath(source);
    try {
      res.set('Cache-Control', 'no-store');
      res.json(await getClassifiedNewsFeed({ source }, feedIdentity(feedPath)));
    } catch (error) {
      throw toFeedError(error);
    }
  });

  return router;
}
