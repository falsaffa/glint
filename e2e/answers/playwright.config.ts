import { defineConfig } from '@playwright/test';

import { adminSession, glintURL } from '../support/settings.ts';

// Run with `make answers`, by hand: it holds real conversations with Claude,
// which cost money or count towards a plan's limits.
export default defineConfig({
  globalSetup: '../support/setup.ts',
  webServer: {
    command: 'node ../support/start.ts',
    // In place of the sample shop.
    env: { E2E_SAMPLE: '../answers/glimmer.sql' },
    url: `${glintURL}/healthz`,
    reuseExistingServer: false,
    timeout: 60_000,
    stdout: 'ignore',
    stderr: 'pipe',
    gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
  },
  use: { baseURL: glintURL, storageState: adminSession },
  testDir: '.',
  testMatch: 'measure.ts',
  // Beside the answers, which it would otherwise clear.
  outputDir: './results/playwright',
  reporter: 'line',
  workers: 1,
  timeout: 0,
});
