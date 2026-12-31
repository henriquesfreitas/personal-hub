import { test, expect } from '@playwright/test';
import {
  gotoHomePage,
  resetDatabase,
  seedOrder,
  seedStockInvestment,
  seedTestFixtures,
} from './helpers';

test.beforeEach(async () => {
  await resetDatabase();
});

test('reviews and approves a pending SPLIT corporate event and updates portfolio position', async ({ page }) => {
  await gotoHomePage(page);
  const stock = await seedStockInvestment(page, { ticker: 'WEGE3', sector: 'Indústria' });
  await seedOrder(page, stock.id, {
    type: 'BUY',
    quantity: 100,
    price: 40,
    orderDate: '2026-01-15',
  });

  await seedTestFixtures({
    corporateEvents: [
      {
        investmentId: stock.id,
        fingerprint: 'e2e-wege3-split-2-1',
        type: 'SPLIT',
        title: 'Desdobramento 2:1',
        summary: 'Desdobramento de ações na proporção de 2 para 1.',
        eventDate: '2026-03-01',
        sourceName: 'B3',
        suggestedAction: {
          applyOrder: true,
          orderType: 'SPLIT',
          splitFactor: 2,
          bonusRatio: null,
          bonusQuantity: null,
          bonusUnitCost: null,
          orderDate: '2026-03-01',
          adjustTargets: false,
          targetFactor: null,
          renameTicker: false,
          newTicker: null,
          suggestedComment: 'Desdobramento 2:1 aplicado',
          importanceReason: 'Ações multiplicadas por 2x.',
          alreadyAppliedOrderId: null,
          alreadyAppliedOrderSummary: null,
        },
      },
    ],
  });

  await page.reload();

  // Corporate events banner surfaces pending alert
  const reviewBtn = page.getByRole('button', { name: /Review Suggestions/i });
  await expect(reviewBtn).toBeVisible({ timeout: 10_000 });
  await reviewBtn.click();

  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('WEGE3');
  await expect(dialog.locator('[data-severity="HIGH"]')).toBeVisible();

  // Approve event
  await dialog.getByRole('button', { name: /Approve & Apply/i }).click();
  await expect(dialog.getByText(/No pending corporate event alerts/i)).toBeVisible({ timeout: 10_000 });

  // Close dialog and verify WEGE3 position doubled to 200
  await page.keyboard.press('Escape');
  const row = page.getByRole('row', { name: /View comments for WEGE3/i });
  await expect(row).toContainText('200', { timeout: 10_000 });
});
