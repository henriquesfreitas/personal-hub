import { test, expect } from '@playwright/test';
import {
  ADMIN_CREDENTIALS,
  AMANDA_PASSWORD,
  CLIENT_ORIGIN,
  loginViaUi,
  resetDatabase,
} from './helpers';

test.beforeEach(async () => {
  await resetDatabase();
});

test('redirects unauthenticated visitors to /login with returnTo including /news (ADMIN-only)', async ({ page }) => {
  await page.goto('/bills-control');
  await expect(page).toHaveURL(/\/login\?returnTo=%2Fbills-control/);
  await expect(page.getByRole('heading', { name: 'Finance Manager' })).toBeVisible();

  // /news UI page requires authentication with ADMIN permission (only /news/feed* XML is public)
  await page.goto('/news');
  await expect(page).toHaveURL(/\/login\?returnTo=%2Fnews/);
  await expect(page.getByRole('heading', { name: 'Finance Manager' })).toBeVisible();
});

test('rejects invalid credentials and succeeds with valid login, surviving reload and clearing on logout', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Username').fill(ADMIN_CREDENTIALS.username);
  await page.getByLabel('Password').fill('wrong-password-123');
  await page.getByRole('button', { name: 'Sign in' }).click();

  await expect(page.getByRole('alert')).toContainText('Invalid credentials');

  await page.getByLabel('Password').fill(ADMIN_CREDENTIALS.password);
  await page.getByRole('button', { name: 'Sign in' }).click();

  await expect(page.getByRole('heading', { name: 'Finance Investment Manager' })).toBeVisible();

  // Reloading keeps the authenticated session cookie active
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Finance Investment Manager' })).toBeVisible();

  // Signing out clears the session and redirects back to /login
  await page.getByRole('button', { name: /sign out/i }).click();
  await expect(page).toHaveURL(/\/login/);

  await page.goto('/');
  await expect(page).toHaveURL(/\/login/);
});

test('restricts a BILLS_CONTROL-only user (amanda) away from investments, budgets, news, and streaming', async ({ page }) => {
  test.skip(!AMANDA_PASSWORD, 'Set AMANDA_PASSWORD or E2E_AMANDA_PASSWORD to run restricted-user E2E test');

  await loginViaUi(page, { username: 'amanda', password: AMANDA_PASSWORD });

  await expect(page).toHaveURL(/\/bills-control/);
  await page.goto('/budgets');
  await expect(page).toHaveURL(/\/bills-control/);
  await page.goto('/news');
  await expect(page).toHaveURL(/\/bills-control/);
  await page.goto('/streaming');
  await expect(page).toHaveURL(/\/bills-control/);
});

test('allows authenticated ADMIN user to open /news page', async ({ page }) => {
  await page.route('**/api/news**', (route) =>
    route.fulfill({
      status: 200,
      headers: {
        'content-type': 'application/json',
        'access-control-allow-origin': CLIENT_ORIGIN,
        'access-control-allow-credentials': 'true',
      },
      body: JSON.stringify({
        source: 'infomoney',
        feedPath: '/news/feed',
        title: 'InfoMoney RSS',
        lastBuildDate: '2026-12-29T12:00:00.000Z',
        filter: ['Patrocinado'],
        included: [
          {
            id: 'story-1',
            title: 'Selic update',
            link: 'https://www.infomoney.com.br/mercados/selic-update/',
            publishedAt: '2026-12-29T10:00:00.000Z',
            categories: ['Mercados'],
            summary: 'Market summary',
          },
        ],
        excluded: [],
        xml: '<rss version="2.0"><channel><title>InfoMoney</title></channel></rss>',
      }),
    }),
  );

  await loginViaUi(page, ADMIN_CREDENTIALS);
  await expect(page.getByRole('heading', { name: 'Finance Investment Manager' })).toBeVisible();

  await page.goto('/news');
  await expect(page).toHaveURL(/\/news$/);
  await expect(page.getByText('Selic update')).toBeVisible({ timeout: 10_000 });
});
