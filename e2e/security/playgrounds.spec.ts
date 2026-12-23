import { expect, test } from '../support/test.ts';

// Anyone can open these, signed in or not.
test.use({ storageState: { cookies: [], origins: [] } });

for (const [path, heading] of [
  ['/playground/charts', 'Chart playground'],
  ['/playground/charts/simple-bar', 'Chart playground'],
  ['/playground/design', 'Design playground'],
] as const) {
  test(`${path} never calls the API`, async ({ page }) => {
    const calls: string[] = [];
    page.on('request', (request) => {
      const { pathname } = new URL(request.url());
      if (pathname !== path && !pathname.startsWith('/assets/')) {
        calls.push(pathname);
      }
    });
    await page.goto(path);
    await expect(page.getByRole('heading', { name: heading }).first()).toBeVisible();
    if (path === '/playground/charts') {
      await page.getByRole('radiogroup', { name: 'Color scheme' }).getByText('Dark').click();
      await expect(page.locator('html')).toHaveAttribute('data-mantine-color-scheme', 'dark');
      // Every example is there, and clicking one opens it at an address of its own.
      await expect(page.locator('canvas').first()).toBeVisible();
      await expect(page.getByRole('img', { name: /pie chart/ })).toBeVisible();
      await page.getByRole('link', { name: 'Pie', exact: true }).click();
      await expect(page).toHaveURL('/playground/charts/pie');
      await expect(page.getByRole('combobox', { name: 'Example' })).toHaveValue('Pie');
      await expect(page.getByRole('img', { name: /pie chart/ })).toBeVisible();
    }
    if (path === '/playground/charts/simple-bar') {
      await expect(page.locator('canvas').first()).toBeVisible();
      await page.getByRole('combobox', { name: 'Example' }).click();
      await page.getByRole('option', { name: 'Pie', exact: true }).click();
      await expect(page.getByRole('img', { name: /pie chart/ })).toBeVisible();
    }
    await page.waitForLoadState('networkidle');
    expect(calls.filter((call) => call !== '/favicon.ico')).toEqual([]);
  });
}
