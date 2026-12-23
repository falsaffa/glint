import { expect, type Locator } from '@playwright/test';

/** How many pixels of a color, such as "#c2185b", are drawn in a chart. */
async function pixelsOf(chart: Locator, color: string): Promise<number> {
  return chart.evaluate((element, hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
    let count = 0;
    for (const canvas of element.querySelectorAll('canvas')) {
      if (canvas.width === 0 || canvas.height === 0) {
        continue;
      }
      const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
      for (let i = 0; i < data.length; i += 4) {
        if (
          data[i + 3]! > 200 &&
          Math.abs(data[i]! - r) < 8 &&
          Math.abs(data[i + 1]! - g) < 8 &&
          Math.abs(data[i + 2]! - b) < 8
        ) {
          count++;
        }
      }
    }
    return count;
  }, color);
}

/**
 * Checks that a chart really loaded: it has a size, nothing is still loading,
 * and its own color was drawn. Axes alone would mean its data is missing.
 */
export async function expectDrawn(chart: Locator, color: string, timeout = 10_000) {
  await expect(chart).toBeVisible({ timeout });
  await expect
    .poll(async () => {
      const box = await chart.boundingBox();
      return Math.min(box?.width ?? 0, box?.height ?? 0);
    }, { message: 'the chart should be at least 80 pixels wide and high', timeout })
    .toBeGreaterThanOrEqual(80);
  await expect
    .poll(() => pixelsOf(chart, color), { message: `the chart should have drawn its data in ${color}`, timeout })
    .toBeGreaterThan(200);
  await expect(chart.page().getByLabel(/^(Loading|Opening)/), 'nothing should still be loading').toHaveCount(0);
}
