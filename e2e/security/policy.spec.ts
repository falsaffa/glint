import { glintURL, providerURL } from '../support/settings.ts';
import { expect, test } from '../support/test.ts';

test('a script that got into the page doesn’t run', async ({ page, problems }) => {
  await page.goto('/');
  await expect(page.getByRole('link', { name: 'Browse' })).toBeVisible();
  await page.evaluate(() => {
    const script = document.createElement('script');
    script.textContent = 'window.ranScript = true';
    document.body.append(script);
    const link = document.createElement('div');
    link.setAttribute('onclick', 'window.ranHandler = true');
    document.body.append(link);
    link.click();
  });
  expect(await page.evaluate(() => 'ranScript' in window || 'ranHandler' in window)).toBe(false);
  await expect.poll(() => problems.all.length).toBe(2);
  problems.expect(/console error: .*Content Security Policy/);
});

test('a page can’t send anything to another address', async ({ page, problems }) => {
  let reached = false;
  await page.route('https://elsewhere.example/**', (route) => {
    reached = true;
    return route.fulfill({ body: '' });
  });
  await page.goto('/');
  await expect(page.getByRole('link', { name: 'Browse' })).toBeVisible();
  const sent = await page.evaluate(() =>
    fetch('https://elsewhere.example/', { mode: 'no-cors' }).then(
      () => true,
      () => false,
    ),
  );
  expect(sent).toBe(false);
  expect(reached).toBe(false);
  problems.expect(/console error: .*Content Security Policy/);
});

test('another site can’t show Glint inside its own page', async ({ page, problems }) => {
  // The stand-in for the identity provider is another site, since its port is different.
  await page.goto(`${providerURL}/authorize`);
  await page.evaluate((address) => {
    const frame = document.createElement('iframe');
    frame.src = address;
    document.body.append(frame);
  }, glintURL);
  await expect.poll(() => problems.all.join('\n')).toMatch(/frame-ancestors/);
  problems.expect(/frame-ancestors|ERR_BLOCKED_BY_RESPONSE/);
  await expect(page.frameLocator('iframe').getByRole('link', { name: 'Browse' })).toHaveCount(0);
});

// Every test fails if the policy blocks something. These open the pages that no journey does.
for (const path of [
  '/settings/general',
  '/settings/users',
  '/settings/groups',
  '/settings/content',
  '/settings/charts',
  '/settings/ai',
  '/settings/status',
]) {
  test(`${path} works under the policy`, async ({ page }) => {
    await page.goto(path);
    await expect(page).toHaveURL(path);
    await expect(page.getByRole('main').getByRole('heading').first()).toBeVisible();
    await expect(page.getByLabel(/^Loading/)).toHaveCount(0);
  });
}
