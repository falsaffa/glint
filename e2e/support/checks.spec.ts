// Tests of the tests: each breaks Glint on purpose, and makes sure that's noticed.
import { expectDrawn } from './chart.ts';
import { barColor, expect, samples, test } from './test.ts';

// Glint's Content-Security-Policy stops requests to other addresses. Without it,
// they reach the check that notices them.
test.use({ bypassCSP: true });

const bars = /bar chart of total by region/;

test('notices a chart with no height', async ({ page, data }) => {
  const chart = await data.chart('Broken', samples.bars);
  await page.goto(`/charts/${chart.id}`);
  const drawn = page.getByRole('img', { name: bars });
  await expectDrawn(drawn, barColor);
  await drawn.evaluate((element) => (element.style.height = '0'));
  await expect(expectDrawn(drawn, barColor, 1000)).rejects.toThrow();
});

test('notices a chart drawn without its data', async ({ page, data }) => {
  const chart = await data.chart('Broken', samples.bars);
  await page.route('**/glint.v1.*/Run*', async (route) => {
    const response = await route.fetch();
    // Every total becomes 0, so the axes are drawn but no bars are.
    const body = (await response.text()).replace(/"text":"[\d.]+"/g, '"text":"0"');
    await route.fulfill({ response, body });
  });
  await page.goto(`/charts/${chart.id}`);
  const drawn = page.getByRole('img', { name: bars });
  await expect(drawn).toBeVisible();
  await expect(expectDrawn(drawn, barColor, 1000)).rejects.toThrow(/drawn its data/);
});

test('notices chart code that fails to download', async ({ page, data, problems }) => {
  const chart = await data.chart('Broken', samples.bars);
  let blocked = 0;
  await page.route('**/assets/EChart-*.js', (route) => {
    blocked++;
    return route.abort('failed');
  });
  await page.goto(`/charts/${chart.id}`);
  await expect.poll(() => blocked).toBeGreaterThan(0);
  await expect(expectDrawn(page.getByRole('img', { name: bars }), barColor, 1000)).rejects.toThrow();
  problems.expect(/failed request: .*\/assets\/EChart-/);
  problems.expect(/uncaught error|console error/);
});

test('notices uncaught errors, failed calls, and requests to other addresses', async ({ page, problems }) => {
  await page.goto('/playground/charts');
  await page.route('https://elsewhere.example/**', (route) => route.fulfill({ body: '' }));
  await page.evaluate(() => {
    setTimeout(() => {
      throw new Error('on purpose');
    });
    void fetch('https://elsewhere.example/', { mode: 'no-cors' });
    void fetch('/glint.v1.ChartService/NoSuchMethod', { method: 'POST' });
  });
  await expect.poll(() => problems.all.length).toBe(3);
  problems.expect(/uncaught error: on purpose/);
  problems.expect(/request to another address: https:\/\/elsewhere\.example/);
  problems.expect(/error response: 404 .*NoSuchMethod/);
});
