import { expect, test } from '../support/test.ts';

test('the tab and home screens get Glint’s icons', async ({ page, request }) => {
  await page.goto('/');
  const icons = page.locator('link[rel="icon"], link[rel="apple-touch-icon"]');
  await expect(icons).toHaveCount(3);
  for (const icon of await icons.all()) {
    const address = (await icon.getAttribute('href'))!;
    // An address that isn't a file gets the page instead, so its kind has to be checked.
    const file = await request.get(address);
    expect(file.headers()['content-type'], address).toMatch(/^image\//);
    // And the browser can draw it, under the page's own policy.
    const width = await page.evaluate(async (src) => {
      const image = new Image();
      image.src = src;
      await image.decode();
      return image.naturalWidth;
    }, address);
    expect(width, address).toBeGreaterThan(0);
  }
});

test('Glint’s loader shows while a page waits, and goes once it’s ready', async ({ page }) => {
  let answer = () => {};
  const asked = new Promise<void>((resolve) => (answer = resolve));
  await page.route('**/glint.v1.*/GetCurrentUser', async (route) => {
    await asked;
    await route.continue();
  });
  await page.goto('/');
  const loader = page.getByRole('progressbar', { name: 'Loading Glint' });
  await expect(loader).toBeVisible();
  const box = (await loader.boundingBox())!;
  expect(box.height).toBeCloseTo(36, 0);
  expect(box.width).toBeCloseTo(43.2, 0);
  await expect(loader.locator('circle').first()).toHaveCSS('animation-name', 'glint-loader-dot');

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(loader.locator('circle').first()).toHaveCSS('animation-name', 'none');

  answer();
  await expect(page.getByRole('link', { name: 'Glint', exact: true })).toHaveText('Glint');
  await expect(loader).toHaveCount(0);
});
