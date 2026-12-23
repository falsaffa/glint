import { existsSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';

import { expect, test as base, type Page } from '@playwright/test';

/** Every example in the gallery at `/playground/charts`, and its type of chart. */
const examples = {
  'Simple bar': 'series',
  'Simple line': 'series',
  'Compare two quarters': 'series',
  'Stacked bars': 'series',
  'Horizontal bars': 'series',
  'Bars and a line': 'series',
  Pie: 'pie',
  Treemap: 'treemap',
  'Treemap with groups': 'treemap',
  Scatter: 'scatter',
  Distribution: 'distribution',
  'Distribution with lines': 'distribution',
  'Distribution of whole numbers': 'distribution',
  'Distribution below zero': 'distribution',
  'Distribution of counts': 'distribution',
  'Distribution of text': 'distribution',
  Funnel: 'funnel',
  'A/B test': 'ab-test',
  'A/B test, as funnels': 'ab-test',
  'A/B test, only the results': 'ab-test',
  'A/B test, too soon to tell': 'ab-test',
  'A/B test, a worse variant': 'ab-test',
  'A/B test, not worse': 'ab-test',
  Matrix: 'matrix',
  'Matrix, good and bad': 'matrix',
  Table: 'table',
};

const repo = join(import.meta.dirname, '../..');
const website = join(repo, 'website/dist');
const types: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
};

/** The built website, read from disk. The playground calls no API, so it needs no server. */
const test = base.extend({
  page: async ({ page }, use) => {
    await page.route('**/*', (route) => {
      const { pathname } = new URL(route.request().url());
      const file = extname(pathname) ? join(website, pathname) : join(website, 'index.html');
      return existsSync(file)
        ? route.fulfill({ body: readFileSync(file), contentType: types[extname(file)] })
        : route.fulfill({ status: 404 });
    });
    await use(page);
  },
});

async function choose(page: Page, example: string) {
  await page.getByRole('combobox', { name: 'Example' }).click();
  await page.getByRole('option', { name: example, exact: true }).click();
}

for (const mode of ['light', 'dark'] as const) {
  test.describe(`in ${mode} mode`, () => {
    test.use({ colorScheme: mode });

    for (const [example, type] of Object.entries(examples)) {
      test(example, async ({ page }) => {
        await page.goto('/playground/charts/simple-bar');
        await expect(page.locator('html')).toHaveAttribute('data-mantine-color-scheme', mode);
        await expect(page.locator('canvas').first()).toBeVisible();
        // Text on a canvas isn't drawn again when its font arrives, so the
        // chart is drawn after that.
        await page.evaluate(() => document.fonts.ready);
        await choose(page, example === 'Pie' ? 'Table' : 'Pie');
        await choose(page, example);
        await page.mouse.move(0, 0);

        // The chart comes before the table of sample data. A table is taken with its title.
        const isTable = type === 'table' || type === 'matrix';
        const chart = isTable
          ? page.getByRole('table').first().locator('xpath=../..')
          : type === 'ab-test'
            ? // Its bars are pictures, and its results are text around them.
              page.getByRole('figure', { name: /A\/B test/ })
            : page.getByRole('img', { name: /chart|treemap|scatter plot|funnel|distribution/ });
        await expect(chart).toBeVisible();
        if (type === 'ab-test') {
          const pictures = { 'A/B test, as funnels': 3, 'A/B test, only the results': 0 }[example] ?? 1;
          await expect(chart.locator('canvas')).toHaveCount(pictures);
        }
        const name = example.toLowerCase().replace(/[^a-z]+/g, '-');
        await expect(chart).toHaveScreenshot(`${name}-${mode}.png`);
      });
    }
  });
}

test('every example and every type of chart has a screenshot', async ({ page }) => {
  await page.goto('/playground/charts/simple-bar');
  await page.getByRole('combobox', { name: 'Example' }).click();
  await expect(page.getByRole('option')).toHaveText(Object.keys(examples));

  const schema = JSON.parse(readFileSync(join(repo, 'schemas/chart-config.v1.json'), 'utf8')) as {
    oneOf: { properties: { type: { const: string } } }[];
  };
  const all = schema.oneOf.map(({ properties }) => properties.type.const);
  expect([...new Set(Object.values(examples))].sort()).toEqual(all.sort());
});
