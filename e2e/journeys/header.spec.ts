import type { Page } from '@playwright/test';

import { expect, test } from '../support/test.ts';

/** The shades in the gap between Glint's name and the pages, from the header's top to just below it: 0 is black, 255 white. */
async function gap(page: Page) {
  const picture = await page.screenshot({ clip: { x: 150, y: 0, width: 130, height: 64 }, scale: 'css' });
  return page.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
    context.drawImage(image, 0, 0);
    const greens = context.getImageData(0, 0, image.width, image.height).data.filter((_, i) => i % 4 === 1);
    return [...new Set(greens)].sort((a, b) => a - b);
  }, picture.toString('base64'));
}

test('once scrolled, the header’s parts float over the page, which shows between them', async ({ page }) => {
  await page.goto('/account');
  const nav = page.getByRole('navigation', { name: 'Main' });
  await expect(nav).toBeVisible();
  // Black and white stripes down a long page. A surface, a blur, or a line over them would add grays.
  await page.evaluate(() => {
    const stripes = document.createElement('div');
    stripes.style.cssText =
      'position: absolute; inset: 0 0 auto; height: 3000px; background: repeating-linear-gradient(90deg, #000 0 8px, #fff 8px 16px)';
    document.body.append(stripes);
  });
  const parts = [
    page.getByRole('link', { name: 'Glint', exact: true }),
    nav,
    page.getByRole('button', { name: 'New', exact: true }),
    page.getByRole('button', { name: /^Notifications/ }),
    page.getByRole('button', { name: 'Ada Admin' }),
    page.getByRole('button', { name: 'Bookmarks', exact: true }),
  ];
  expect(await gap(page)).toEqual([0, 255]);
  for (const part of parts) {
    await expect(part).toHaveCSS('box-shadow', 'none');
  }

  await page.mouse.wheel(0, 400);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(400);
  for (const part of parts) {
    await expect(part).not.toHaveCSS('box-shadow', 'none');
  }
  // Bare at the top of the page, these have a surface now, so what's under them doesn't show through.
  for (const bare of [parts[0]!, parts[3]!]) {
    await expect(bare).toHaveCSS('background-color', /^rgb\(/);
  }
  await expect(parts[5]!).toHaveCSS('background-color', /^rgb\(/);
  expect(await gap(page)).toEqual([0, 255]);
  // What shows between the parts can be clicked.
  expect(await page.evaluate(() => document.elementFromPoint(200, 30)?.closest('header') ?? null)).toBeNull();

  await nav.getByRole('link', { name: 'Browse' }).click();
  await expect(page).toHaveURL('/browse');
});
