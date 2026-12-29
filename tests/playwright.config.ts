import { defineConfig } from '@playwright/test';
import { DASHBOARD_URL } from './lib/stack.ts';

export default defineConfig({
  testDir: 'e2e',
  outputDir: 'test-results',
  globalSetup: './e2e/setup.ts',
  // The tests share one stack.
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  reporter: 'list',
  use: {
    baseURL: DASHBOARD_URL,
    // Windows always has Edge, so no other browser must be downloaded.
    ...(process.platform === 'win32' && { channel: 'msedge' }),
    trace: 'retain-on-failure',
  },
});
