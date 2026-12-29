import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/__tests__/setup.ts'],
    include: ['src/__tests__/**/*.test.{ts,tsx}'],
    // UI tests can take longer to render in the resource-constrained production test container.
    testTimeout: 30_000,
    pool: 'vmForks',        // forks pool crashes with Vite 8 in node_modules; vmForks works correctly
    fileParallelism: false, // run serially to avoid module-cache collisions
    // With fileParallelism: false (maxWorkers = 1), Vitest defaults vmMemoryLimit to 100% of host RAM,
    // so vmForks never recycles the worker and pinned jsdom/VM contexts accumulate across files until
    // the VPS starts swapping. Recycle the worker once V8 heap reaches 256 MB.
    vmMemoryLimit: '256Mb',
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov', 'html'],
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/__tests__/**', 'src/main.tsx', 'src/vite-env.d.ts', 'src/types/**'],
      thresholds: {
        lines: 80,
        functions: 80,
        branches: 80,
        statements: 80,
      },
    },
  },
});
