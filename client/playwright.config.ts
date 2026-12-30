import { defineConfig, devices } from '@playwright/test';
import { fileURLToPath } from 'url';
import path from 'path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_PORT = process.env['E2E_SERVER_PORT'] ?? '3001';
const CLIENT_PORT = process.env['E2E_CLIENT_PORT'] ?? '5174';
const SERVER_URL = process.env['E2E_API_BASE_URL'] ?? `http://localhost:${SERVER_PORT}`;
const CLIENT_URL = process.env['E2E_CLIENT_ORIGIN'] ?? `http://localhost:${CLIENT_PORT}`;
const serverRoot = path.resolve(__dirname, '../server');

/**
 * Playwright E2E configuration.
 *
 * Uses dedicated ports (default 3001 / 5174) and `reuseExistingServer=false`
 * so E2E runs cleanly against the isolated test database (`finance_manager_test`,
 * provisioned by `scripts/with-test-db.mjs`) even when the local dev servers
 * are already running on 3000 / 5173.
 */
export default defineConfig({
  testDir: './e2e',
  testIgnore: /security-csp\.spec\.ts/,
  fullyParallel: false, // serial — tests share isolated test DB state via reset endpoint
  forbidOnly: !!process.env['CI'],
  retries: process.env['CI'] ? 2 : 0,
  workers: 1,
  reporter: 'html',
  use: {
    baseURL: CLIENT_URL,
    trace: 'on-first-retry',
    actionTimeout: 10_000,
    navigationTimeout: 15_000,
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: [
    {
      // Express API server — runs on dedicated E2E port against isolated test DB
      command: 'npx tsx src/index.ts',
      cwd: serverRoot,
      url: `${SERVER_URL}/health`,
      reuseExistingServer: false,
      timeout: 30_000,
      env: {
        ...process.env,
        PORT: SERVER_PORT,
        CORS_ORIGIN: CLIENT_URL,
        NODE_ENV: 'test',
        ALLOW_TEST_RESET: 'true',
      },
    },
    {
      // Vite dev server — runs on dedicated E2E port pointing at the E2E API server
      command: `npm run dev -- --port ${CLIENT_PORT} --strictPort`,
      url: CLIENT_URL,
      reuseExistingServer: false,
      timeout: 30_000,
      env: {
        ...process.env,
        VITE_API_BASE_URL: SERVER_URL,
      },
    },
  ],
});
