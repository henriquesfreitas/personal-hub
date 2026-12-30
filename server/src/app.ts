import express, { type Application, type Request, type Response, type NextFunction } from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import type { Prisma } from './generated/prisma/client.js';
import { createInvestmentRouter } from './routes/investment-routes.js';
import { createInvestmentOrderRouter, createOrdersRouter } from './routes/order-routes.js';
import { createCommentRouter } from './routes/comment-routes.js';
import { createPortfolioCommentRouter } from './routes/portfolio-comment-routes.js';
import { createTreasuryProductRouter } from './routes/treasury-product-routes.js';
import { createAuthRouter } from './routes/auth-routes.js';
import { createBillRouter } from './routes/bill-routes.js';
import { createBudgetRouter } from './routes/budget-routes.js';
import { createNewsApiRouter, createPublicNewsFeedRouter } from './routes/news-routes.js';
import { createConcursoRouter } from './routes/concurso-routes.js';
import { createPromotionRouter } from './routes/promotion-routes.js';
import { createCorporateEventRouter } from './routes/corporate-event-routes.js';
import { createStreamingRouter } from './routes/streaming-routes.js';
import { createNotificationRouter } from './routes/notification-routes.js';
import { createAuthService } from './services/auth-service.js';
import { createAuthMiddleware } from './middleware/auth-middleware.js';
import { createCsrfMiddleware } from './middleware/csrf-middleware.js';
import { errorHandler } from './middleware/error-middleware.js';
import { requirePermission } from './middleware/permission-middleware.js';
import { prisma } from './lib/prisma-client.js';
import { isSafeTestDatabaseUrl } from './lib/test-db-guard.js';

/**
 * Creates and configures the Express application.
 * Kept separate from the HTTP server bootstrap (index.ts) so tests
 * can import the app without binding to a port.
 */
export function createApp(): Application {
  const app = express();
  app.disable('x-powered-by');
  // Single nginx reverse proxy in front of the server: trusting it makes
  // req.protocol reflect X-Forwarded-Proto.
  app.set('trust proxy', 1);
  const corsOrigin = process.env['CORS_ORIGIN'] ?? 'http://localhost:5173';

  // ── Middleware ──────────────────────────────────────────────────────────────
  // API/RSS server does not serve HTML; enforce a strict API-safe CSP here
  // (document CSP lives in client/nginx.conf) while allowing cross-origin
  // API/RSS reads without breaking CORS or feed readers.
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'none'"],
        frameAncestors: ["'none'"],
      },
    },
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    xFrameOptions: { action: 'deny' },
  }));
  app.use(cors({
    origin: corsOrigin,
    credentials: true,
  }));
  // Defer JSON body parsing for the 6 MB IMDb CSV upload until after auth + ADMIN checks.
  const defaultJsonParser = express.json();
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.path.replace(/\/+$/, '') === '/api/streaming/watchlist/import-csv') {
      next();
      return;
    }
    defaultJsonParser(req, res, next);
  });
  app.use(cookieParser());
  app.use('/api', createCsrfMiddleware(corsOrigin));
  app.use('/api', (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  // ── Auth setup ──────────────────────────────────────────────────────────────
  const authService = createAuthService({ db: prisma });
  const authMiddleware = createAuthMiddleware({ authService });

  // ── Public routes ───────────────────────────────────────────────────────────
  app.get('/health', (_req: Request, res: Response) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  app.use('/api/auth', createAuthRouter(authService));
  app.use(createPublicNewsFeedRouter());

  // Test-only reset/seed routes require explicit opt-in via env vars AND a dedicated test DB.
  if (
    process.env['NODE_ENV'] === 'test' &&
    process.env['ALLOW_TEST_RESET'] === 'true' &&
    isSafeTestDatabaseUrl(process.env['DATABASE_URL'])
  ) {
    app.post('/api/test/reset', async (_req: Request, res: Response) => {
      await prisma.promotionCouponMatch.deleteMany({});
      await prisma.promotionPriceCheck.deleteMany({});
      await prisma.promotionWatch.deleteMany({});
      await prisma.concursoSearchSourceLog.deleteMany({});
      await prisma.concursoSearchRun.deleteMany({});
      await prisma.concurso.deleteMany({});
      await prisma.budgetItem.deleteMany({});
      await prisma.budget.deleteMany({});
      await prisma.billMonthSettlement.deleteMany({});
      await prisma.bill.deleteMany({});
      await prisma.portfolioComment.deleteMany({});
      await prisma.corporateEventCheckSourceLog.deleteMany({});
      await prisma.corporateEventCheckRun.deleteMany({});
      await prisma.corporateEvent.deleteMany({});
      await prisma.streamingSyncSourceLog.deleteMany({});
      await prisma.streamingSyncRun.deleteMany({});
      await prisma.streamingTitle.deleteMany({});
      await prisma.streamingConfig.deleteMany({});
      await prisma.comment.deleteMany({});
      await prisma.order.deleteMany({});
      await prisma.investment.deleteMany({});
      res.json({ ok: true });
    });

    // Test-only fixture seeding for deterministic Playwright E2E runs (never mounted outside test mode).
    app.post('/api/test/seed-fixtures', async (req: Request, res: Response) => {
      const body = (req.body ?? {}) as {
        corporateEvents?: Array<{
          investmentId: string;
          fingerprint: string;
          type: 'SPLIT' | 'BONUS' | 'REVERSE_SPLIT' | 'MATERIAL_FACT';
          title: string;
          summary: string;
          eventDate?: string;
          sourceName?: string;
          suggestedAction?: Prisma.InputJsonValue;
        }>;
        concursos?: Array<{
          fingerprint: string;
          title: string;
          organization: string;
          locationScope: 'SANTA_CATARINA' | 'REMOTE' | 'NACIONAL';
          city?: string | null;
          state?: string | null;
          status: 'OPEN' | 'UPCOMING' | 'CLOSED';
          sourceName: string;
          sourceUrl: string;
        }>;
        streamingTitles?: Array<{
          imdbId: string;
          title: string;
          originalTitle?: string;
          mediaType: 'MOVIE' | 'SERIES';
          releaseYear?: number;
          imdbRating?: number;
          imdbVotes?: number;
          genres?: string[];
          platforms?: Array<'HBO_MAX' | 'GLOBOPLAY'>;
          hboMaxUrl?: string | null;
          globoplayUrl?: string | null;
          inWatchlist?: boolean;
        }>;
      };

      const createdCorporateEvents: string[] = [];
      for (const evt of body.corporateEvents ?? []) {
        const row = await prisma.corporateEvent.create({
          data: {
            investmentId: evt.investmentId,
            fingerprint: evt.fingerprint,
            type: evt.type,
            status: 'PENDING',
            title: evt.title,
            summary: evt.summary,
            eventDate: evt.eventDate ? new Date(`${evt.eventDate}T12:00:00Z`) : null,
            sourceName: evt.sourceName ?? 'B3',
            ...(evt.suggestedAction !== undefined ? { suggestedAction: evt.suggestedAction } : {}),
          },
        });
        createdCorporateEvents.push(row.id);
      }

      const createdConcursos: string[] = [];
      for (const c of body.concursos ?? []) {
        const row = await prisma.concurso.create({
          data: {
            fingerprint: c.fingerprint,
            title: c.title,
            organization: c.organization,
            locationScope: c.locationScope,
            city: c.city ?? null,
            state: c.state ?? null,
            status: c.status,
            sourceName: c.sourceName,
            sourceUrl: c.sourceUrl,
          },
        });
        createdConcursos.push(row.id);
      }

      const createdStreamingTitles: string[] = [];
      for (const t of body.streamingTitles ?? []) {
        const row = await prisma.streamingTitle.create({
          data: {
            imdbId: t.imdbId,
            title: t.title,
            originalTitle: t.originalTitle ?? t.title,
            mediaType: t.mediaType,
            releaseYear: t.releaseYear ?? 2024,
            imdbRating: t.imdbRating ?? 8.2,
            imdbVotes: t.imdbVotes ?? 50000,
            genres: t.genres ?? ['Drama'],
            platforms: t.platforms ?? ['HBO_MAX'],
            hboMaxUrl: t.hboMaxUrl ?? null,
            globoplayUrl: t.globoplayUrl ?? null,
            inWatchlist: t.inWatchlist ?? false,
          },
        });
        createdStreamingTitles.push(row.id);
      }

      res.status(201).json({
        corporateEventIds: createdCorporateEvents,
        concursoIds: createdConcursos,
        streamingTitleIds: createdStreamingTitles,
      });
    });
  }

  // ── Authenticated routes with router-level RBAC ─────────────────────────────
  app.use('/api', authMiddleware);

  app.use('/api/notifications', createNotificationRouter());

  app.use('/api/investments/plan-comments', requirePermission('INVESTMENTS'), createPortfolioCommentRouter());
  app.use('/api/investments', requirePermission('INVESTMENTS'), createCommentRouter());
  app.use('/api/investments', requirePermission('INVESTMENTS'), createInvestmentOrderRouter());
  app.use('/api/investments', requirePermission('INVESTMENTS'), createInvestmentRouter());
  app.use('/api/orders', requirePermission('INVESTMENTS'), createOrdersRouter());
  app.use('/api/treasury-products', requirePermission('INVESTMENTS'), createTreasuryProductRouter());
  app.use('/api/corporate-events', requirePermission('INVESTMENTS'), createCorporateEventRouter());
  app.use('/api/bills', requirePermission('BILLS_CONTROL'), createBillRouter());
  app.use('/api/budgets', requirePermission('BUDGET'), createBudgetRouter());
  app.use('/api/concursos', requirePermission('CONCURSOS'), createConcursoRouter());
  app.use('/api/promotions', requirePermission('PROMOTIONS'), createPromotionRouter());
  app.use('/api/news', requirePermission('ADMIN'), createNewsApiRouter());
  app.use('/api/streaming', requirePermission('ADMIN'), createStreamingRouter());

  // ── Centralized error handler (must be last) ────────────────────────────────
  app.use(errorHandler);

  return app;
}
