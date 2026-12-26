import type { Locator } from '@playwright/test';

import { expect, test } from '../support/test.ts';

/** How clearly a callout's title and icon stand out from its background, from 1 to 21. */
const contrast = (callout: Locator) =>
  callout.evaluate((element) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    // Each color is drawn over the ones before it, as on the page, since some are see-through.
    const luminance = (...colors: string[]) => {
      for (const color of colors) {
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
      }
      const [r, g, b] = [...context.getImageData(0, 0, 1, 1).data].map((value) => {
        const part = value / 255;
        return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const page = getComputedStyle(document.body).backgroundColor;
    const { backgroundColor, color } = getComputedStyle(element);
    const behind = luminance(page, backgroundColor);
    const ink = luminance(page, backgroundColor, color);
    return (Math.max(behind, ink) + 0.05) / (Math.min(behind, ink) + 0.05);
  });

for (const mode of ['light', 'dark'] as const) {
  test(`each kind of callout has an icon, and reads in ${mode} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: mode });
    await page.goto('/playground/design');
    await expect(page.locator('html')).toHaveAttribute('data-mantine-color-scheme', mode);
    for (const name of [
      'This chart’s query failed',
      'This shows only the first 10,000 rows',
      'Use a read-only database user',
      'Glint can connect',
    ]) {
      const callout = page.getByRole('alert', { name });
      await expect(callout.locator('svg')).toBeVisible();
      expect(await contrast(callout), name).toBeGreaterThanOrEqual(4.5);
    }
  });
}
