import { test, expect } from '@playwright/test';
import { loginViaApi, resetDatabase, seedTestFixtures } from './helpers';

test.beforeEach(async ({ page }) => {
  await resetDatabase();
  await loginViaApi(page);
  await page.addInitScript(() => {
    window.localStorage.setItem('finance-manager:language', 'en');
  });
});

test('lists seeded IT public exams, toggles favorite, and dismisses an exam', async ({ page }) => {
  await seedTestFixtures({
    concursos: [
      {
        fingerprint: 'e2e-concurso-1',
        title: 'Analista de Sistemas — Prefeitura de Tubarão',
        organization: 'Prefeitura de Tubarão',
        locationScope: 'SANTA_CATARINA',
        city: 'Tubarão',
        state: 'SC',
        status: 'OPEN',
        sourceName: 'PCI Concursos',
        sourceUrl: 'https://www.pciconcursos.com.br/noticias/e2e-sample',
      },
    ],
  });

  await page.goto('/concursos');
  await expect(page.getByRole('heading', { name: 'IT Public Exams Tracker' })).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText('Analista de Sistemas — Prefeitura de Tubarão')).toBeVisible({ timeout: 10_000 });

  // Favorite and verify in Favorites tab
  await page.getByRole('button', { name: /Favorite|Star/i }).first().click();
  await page.getByRole('button', { name: /^Favorites/i }).click();
  await expect(page.getByText('Analista de Sistemas — Prefeitura de Tubarão')).toBeVisible({ timeout: 10_000 });

  // Dismiss and verify in Dismissed tab
  await page.getByRole('button', { name: /Dismiss/i }).first().click();
  await expect(page.getByText('Analista de Sistemas — Prefeitura de Tubarão')).not.toBeVisible({ timeout: 10_000 });

  await page.getByRole('button', { name: /^Dismissed/i }).click();
  await expect(page.getByText('Analista de Sistemas — Prefeitura de Tubarão')).toBeVisible({ timeout: 10_000 });
});
