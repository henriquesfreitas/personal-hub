import { test, expect } from '@playwright/test';
import { loginViaApi, resetDatabase, seedTestFixtures } from './helpers';

test.beforeEach(async ({ page }) => {
  await resetDatabase();
  await loginViaApi(page);
  await page.addInitScript(() => {
    window.localStorage.setItem('finance-manager:language', 'en');
  });
});

test('filters streaming catalog, marks title viewed, and imports IMDb watchlist CSV without external lookup', async ({ page }) => {
  await seedTestFixtures({
    streamingTitles: [
      {
        imdbId: 'tt0903747',
        title: 'Breaking Bad',
        originalTitle: 'Breaking Bad',
        mediaType: 'SERIES',
        releaseYear: 2008,
        imdbRating: 9.5,
        imdbVotes: 2200000,
        genres: ['Crime', 'Drama'],
        platforms: ['HBO_MAX'],
        hboMaxUrl: 'https://play.max.com/breaking-bad',
      },
      {
        imdbId: 'tt1234567',
        title: 'Globoplay Original',
        originalTitle: 'Globoplay Original',
        mediaType: 'MOVIE',
        releaseYear: 2024,
        imdbRating: 8.1,
        imdbVotes: 25000,
        genres: ['Drama'],
        platforms: ['GLOBOPLAY'],
        globoplayUrl: 'https://globoplay.globo.com/original',
      },
    ],
  });

  await page.goto('/streaming');
  await expect(page.getByRole('heading', { name: 'Streaming Catalog & IMDb Watchlist' })).toBeVisible({ timeout: 10_000 });
  const breakingBadHeading = page.getByRole('heading', { name: 'Breaking Bad' });
  const globoplayHeading = page.getByRole('heading', { name: 'Globoplay Original' });
  await expect(breakingBadHeading).toBeVisible({ timeout: 10_000 });
  await expect(globoplayHeading).toBeVisible();

  // Filter by search input
  await page.getByPlaceholder(/Search title/i).fill('Breaking');
  await expect(breakingBadHeading).toBeVisible();
  await expect(globoplayHeading).not.toBeVisible({ timeout: 10_000 });

  // Mark Breaking Bad as viewed (disappears from default Unviewed view)
  await page.getByRole('button', { name: /Mark as viewed/i }).click();
  await expect(breakingBadHeading).not.toBeVisible({ timeout: 10_000 });

  // Open Watchlist & CSV dialog, disable external JustWatch lookup, and import a CSV watchlist
  await page.getByRole('button', { name: /Watchlist & CSV/i }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();

  const lookupCheckbox = dialog.getByRole('checkbox').first();
  if (await lookupCheckbox.isChecked()) {
    await lookupCheckbox.uncheck();
  }

  const csvContent = 'Position,Const,Created,Modified,Description,Title,URL,Title Type,IMDb Rating,Runtime (mins),Year,Genres,Num Votes,Release Date,Directors\n1,tt0133093,2026-01-01,2026-01-01,,The Matrix,https://www.imdb.com/title/tt0133093/,movie,8.7,136,1999,"Action, Sci-Fi",2000000,1999-03-31,Lana Wachowski\n';
  await dialog.locator('input[type="file"]').setInputFiles({
    name: 'watchlist.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(csvContent, 'utf-8'),
  });

  await expect(dialog.getByText(/Imported 1 title/i)).toBeVisible({ timeout: 10_000 });
  await page.keyboard.press('Escape');

  // Switch to IMDb Watchlist tab and verify imported title is listed
  await page.getByRole('tab', { name: /^IMDb Watchlist/i }).click();
  await page.getByPlaceholder(/Search title/i).fill('');
  await expect(page.getByRole('heading', { name: 'The Matrix' })).toBeVisible({ timeout: 10_000 });
});
