import { defineConfig, devices } from '@playwright/test';

import { adminSession, glintURL } from './support/settings.ts';

export default defineConfig({
  projects: [
    // Screenshots are made in Docker, with a config of their own.
    { name: 'browser', testIgnore: ['visual/**', 'speed/**', 'journeys/images.spec.ts'] },
    // How images travel is one setting for the whole of Glint, which these change, so they run one at a time.
    { name: 'images', testMatch: 'journeys/images.spec.ts', workers: 1 },
    // Measured by itself once the others are done, since they'd slow it down.
    { name: 'speed', testMatch: 'speed/**/*.spec.ts', dependencies: ['browser', 'images'], workers: 1 },
  ],
  outputDir: './results',
  reporter: [['list'], ['html', { open: 'never', outputFolder: './report' }]],
  globalSetup: './support/setup.ts',
  fullyParallel: true,
  // A test that only passes sometimes has found something, so it's never retried.
  retries: 0,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  use: {
    ...devices['Desktop Chrome'],
    baseURL: glintURL,
    storageState: adminSession,
    timezoneId: 'UTC',
    locale: 'en-US',
    screenshot: 'on',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'node support/start.ts',
    url: `${glintURL}/healthz`,
    // Never test whatever happens to be running already.
    reuseExistingServer: false,
    timeout: 60_000,
    stdout: 'ignore',
    stderr: 'pipe',
    gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
  },
});
