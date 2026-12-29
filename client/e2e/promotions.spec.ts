import { test, expect } from '@playwright/test';
import { loginViaApi, resetDatabase, seedPromotionWatch } from './helpers';

test.beforeEach(async ({ page }) => {
  await resetDatabase();
  await loginViaApi(page);
  await page.addInitScript(() => {
    window.localStorage.setItem('finance-manager:language', 'en');
  });
});

test('displays seeded promotion watch, edits details, marks as bought, and persists across reload', async ({ page }) => {
  await seedPromotionWatch(page, {
    name: 'Kindle Paperwhite 16GB',
    url: 'https://www.amazon.com.br/dp/B09TMN58KL',
    targetPrice: 600,
    notes: 'Black',
  });

  await page.goto('/promotions');
  await expect(page.getByRole('heading', { name: 'Promotion Price Alerts' })).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText('Kindle Paperwhite 16GB')).toBeVisible({ timeout: 10_000 });

  // Edit watch name and target price
  await page.getByRole('button', { name: /^Edit$/ }).click();
  const editDialog = page.getByRole('dialog');
  await expect(editDialog).toBeVisible();
  const nameInput = editDialog.getByLabel('Product name');
  await nameInput.fill('Kindle Signature Edition');
  await editDialog.getByRole('button', { name: /Save changes/i }).click();
  await expect(page.getByText('Kindle Signature Edition')).toBeVisible({ timeout: 10_000 });

  // Mark as bought
  await page.getByRole('button', { name: /^Bought$/ }).click();
  const boughtDialog = page.getByRole('dialog');
  await expect(boughtDialog).toBeVisible();
  await boughtDialog.getByRole('button', { name: /Confirm purchase/i }).click();

  await expect(page.getByText(/No tracked products yet/i)).toBeVisible({ timeout: 10_000 });
  await page.reload();
  await page.getByRole('button', { name: /Bought \(1\)/i }).click();
  await expect(page.getByText('Kindle Signature Edition')).toBeVisible({ timeout: 10_000 });
});
