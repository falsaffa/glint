import { defineConfig, devices } from '@playwright/test';

// Run with `make screenshots`, only ever in Playwright's Docker image, since
// fonts are drawn differently on each computer.
export default defineConfig({
  testDir: '.',
  outputDir: './results',
  snapshotPathTemplate: '{testDir}/screenshots/{arg}{ext}',
  reporter: [['list'], ['html', { open: 'never', outputFolder: './report' }]],
  fullyParallel: true,
  workers: 4,
  retries: 0,
  expect: {
    timeout: 10_000,
    // The image draws the same way every time, so any difference is a real one.
    toHaveScreenshot: { threshold: 0, maxDiffPixels: 0 },
  },
  use: {
    ...devices['Desktop Chrome'],
    baseURL: 'http://localhost:1238',
    timezoneId: 'UTC',
    locale: 'en-US',
    // Glint draws charts at once, with no animation, for people who ask for this.
    contextOptions: { reducedMotion: 'reduce' },
  },
});
