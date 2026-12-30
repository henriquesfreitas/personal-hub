import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import type { AppPermission } from '../generated/prisma/client.js';

const fakePrisma = {
  adminSession: {
    findUnique: vi.fn(),
    update: vi.fn(),
  },
};

vi.mock('../lib/prisma-client.js', () => ({ prisma: fakePrisma }));

const { createApp } = await import('../app.js');
const { hashSessionToken } = await import('../services/auth-service.js');
const { clearNewsFeedCache } = await import('../services/news-feed-service.js');

const VALID_TOKEN = 'a'.repeat(64);
const HASHED_VALID_TOKEN = hashSessionToken(VALID_TOKEN);
const COOKIE_NAME = process.env['SESSION_COOKIE_NAME'] ?? 'finance_session';
const TRUSTED_ORIGIN = new URL(process.env['CORS_ORIGIN'] ?? 'http://localhost:5173').origin;

function mockSessionPermissions(permissions: AppPermission[]): void {
  fakePrisma.adminSession.findUnique.mockImplementation(
    async ({ where }: { where: { token: string } }) =>
      where.token === HASHED_VALID_TOKEN
        ? {
            token: HASHED_VALID_TOKEN,
            adminId: 'admin-1',
            expiresAt: new Date(Date.now() + 60_000),
            admin: { id: 'admin-1', username: 'test_user', permissions },
          }
        : null,
  );
  fakePrisma.adminSession.update.mockResolvedValue({});
}

beforeEach(() => {
  vi.clearAllMocks();
  clearNewsFeedCache();
});

afterEach(() => {
  clearNewsFeedCache();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('application security responses', () => {
  it('does not send the Express X-Powered-By header', async () => {
    const response = await request(createApp()).get('/health');

    expect(response.status).toBe(200);
    expect(response.headers['x-powered-by']).toBeUndefined();
  });

  it('sends helmet security headers compatible with CORS and RSS feeds', async () => {
    const response = await request(createApp()).get('/health');

    expect(response.status).toBe(200);
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['x-frame-options']).toBe('DENY');
    expect(response.headers['cross-origin-resource-policy']).toBe('cross-origin');
    expect(response.headers['content-security-policy']).toContain("default-src 'none'");
    expect(response.headers['content-security-policy']).toContain("frame-ancestors 'none'");
  });

  it('sets Cache-Control: no-store on /api/auth/login and /api/auth/me', async () => {
    const app = createApp();
    const loginRes = await request(app)
      .post('/api/auth/login')
      .set('Origin', TRUSTED_ORIGIN)
      .send({ username: '' });
    expect(loginRes.headers['cache-control']).toBe('no-store');

    mockSessionPermissions(['INVESTMENTS']);
    const meRes = await request(app)
      .get('/api/auth/me')
      .set('Cookie', `${COOKIE_NAME}=${VALID_TOKEN}`);
    expect(meRes.status).toBe(200);
    expect(meRes.headers['cache-control']).toBe('no-store');
  });

  it('returns 400 on malformed JSON payloads instead of 500', async () => {
    const response = await request(createApp())
      .post('/api/auth/login')
      .set('Content-Type', 'application/json')
      .send('{"username":');

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: 'Invalid JSON payload' });
  });

  it('returns a generic 500 response while logging structured Error details including stack', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    fakePrisma.adminSession.findUnique.mockRejectedValueOnce(new Error('DB connection lost'));
    const response = await request(createApp())
      .get('/api/investments')
      .set('Cookie', `${COOKIE_NAME}=${VALID_TOKEN}`);

    expect(response.status).toBe(500);
    expect(response.body).toEqual({ error: 'Internal server error' });
    expect(errorLog).toHaveBeenCalledOnce();
    const parsedLog = JSON.parse(String(errorLog.mock.calls[0]?.[0])) as {
      level: string;
      message: string;
      err: { name?: string; message?: string; stack?: string };
    };
    expect(parsedLog.message).toContain('DB connection lost');
    expect(parsedLog.err.name).toBe('Error');
    expect(parsedLog.err.stack).toContain('DB connection lost');
  });

  it('rejects state-changing /api requests from untrusted origins via CSRF middleware', async () => {
    const response = await request(createApp())
      .post('/api/auth/login')
      .set('Origin', 'https://evil.example.com')
      .send({ username: 'admin', password: 'password123' });

    expect(response.status).toBe(403);
    expect(response.body).toEqual({ error: 'Invalid request origin' });
  });

  it('requires authentication on all protected /api resource prefixes', async () => {
    const app = createApp();
    const protectedPaths = [
      '/api/notifications/summary',
      '/api/investments',
      '/api/investments/plan-comments',
      '/api/orders',
      '/api/treasury-products',
      '/api/bills',
      '/api/budgets',
      '/api/news',
      '/api/streaming/titles',
    ];

    for (const path of protectedPaths) {
      const response = await request(app).get(path);
      expect(response.status, `Expected 401 for ${path}`).toBe(401);
    }
  });

  it('enforces route-level permissions on createApp()', async () => {
    const app = createApp();

    // User with only BUDGET cannot access investments, orders, treasury products, or bills
    mockSessionPermissions(['BUDGET']);
    for (const path of ['/api/investments', '/api/investments/plan-comments', '/api/orders', '/api/treasury-products', '/api/bills']) {
      const res = await request(app).get(path).set('Cookie', `${COOKIE_NAME}=${VALID_TOKEN}`);
      expect(res.status, `Expected 403 for BUDGET-only user on ${path}`).toBe(403);
    }

    // User with only INVESTMENTS cannot access bills, budgets, or admin news/streaming
    mockSessionPermissions(['INVESTMENTS']);
    for (const path of ['/api/bills', '/api/budgets', '/api/news', '/api/streaming/titles']) {
      const res = await request(app).get(path).set('Cookie', `${COOKIE_NAME}=${VALID_TOKEN}`);
      expect(res.status, `Expected 403 for INVESTMENTS-only user on ${path}`).toBe(403);
    }
  });

  it('keeps /news/feed and /news/feed/tecnoblog public while /api/news requires ADMIN', async () => {
    const rssXml =
      '<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Feed</title><link>https://example.com/</link><description>Desc</description><item><title>Item</title><link>https://example.com/noticias/item/</link></item></channel></rss>';
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() => Promise.resolve(new Response(rssXml, { status: 200 }))),
    );
    const app = createApp();

    const infoMoneyRes = await request(app).get('/news/feed');
    expect(infoMoneyRes.status).toBe(200);

    const tecnoblogRes = await request(app).get('/news/feed/tecnoblog');
    expect(tecnoblogRes.status).toBe(200);

    const tudocelularRes = await request(app).get('/news/feed/tudocelular');
    expect(tudocelularRes.status).toBe(200);

    const unauthApi = await request(app).get('/api/news');
    expect(unauthApi.status).toBe(401);

    mockSessionPermissions(['ADMIN']);
    const adminApi = await request(app)
      .get('/api/news?source=tecnoblog')
      .set('Cookie', `${COOKIE_NAME}=${VALID_TOKEN}`);
    expect(adminApi.status).toBe(200);
  });

  it('rejects unauthenticated and non-ADMIN large payloads to /api/streaming/watchlist/import-csv before 6mb JSON parsing', async () => {
    const app = createApp();
    // >100kb payload (exceeds default express.json limit, would trigger 413 if parsed before auth)
    const largeCsvPayload = JSON.stringify({ csvText: 'Const,Title\n' + 'tt0903747,Breaking Bad\n'.repeat(10_000) });

    const unauth = await request(app)
      .post('/api/streaming/watchlist/import-csv')
      .set('Origin', TRUSTED_ORIGIN)
      .set('Content-Type', 'application/json')
      .send(largeCsvPayload);
    expect(unauth.status).toBe(401);

    mockSessionPermissions(['INVESTMENTS']);
    const forbidden = await request(app)
      .post('/api/streaming/watchlist/import-csv')
      .set('Origin', TRUSTED_ORIGIN)
      .set('Cookie', `${COOKIE_NAME}=${VALID_TOKEN}`)
      .set('Content-Type', 'application/json')
      .send(largeCsvPayload);
    expect(forbidden.status).toBe(403);
  });

  it('only exposes /api/test/reset when NODE_ENV=test, ALLOW_TEST_RESET=true, and DATABASE_URL targets a test DB', async () => {
    vi.stubEnv('DATABASE_URL', 'postgresql://finance:secret@localhost:5432/finance_manager_test');
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('ALLOW_TEST_RESET', 'true');
    expect(
      (await request(createApp()).post('/api/test/reset').set('Origin', TRUSTED_ORIGIN)).status,
    ).toBe(401);

    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('ALLOW_TEST_RESET', 'true');
    expect(
      (await request(createApp()).post('/api/test/reset').set('Origin', TRUSTED_ORIGIN)).status,
    ).toBe(401);

    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('ALLOW_TEST_RESET', '');
    expect(
      (await request(createApp()).post('/api/test/reset').set('Origin', TRUSTED_ORIGIN)).status,
    ).toBe(401);

    // Non-test DB name (e.g. local dev DB) must never expose destructive test reset endpoints
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('ALLOW_TEST_RESET', 'true');
    vi.stubEnv('DATABASE_URL', 'postgresql://finance:secret@localhost:5432/finance_manager');
    expect(
      (await request(createApp()).post('/api/test/reset').set('Origin', TRUSTED_ORIGIN)).status,
    ).toBe(401);
  });
});
