import { glintURL, identityProvider, providerURL } from '../support/settings.ts';
import { expect, test } from '../support/test.ts';

// Linking a provider's account gives it a way in to Glint, so only the person
// themselves may start it, from Glint's own Account page. The stand-in for the
// identity provider is the other site here. Its port is different, which makes
// it a neighbour of Glint's: the browser sends Glint's session cookie along.

test('another site can’t start linking an account for someone', async ({ page, problems }) => {
  await page.goto(`${providerURL}/authorize`);
  const answered = page.waitForResponse((response) => response.url().endsWith('/link'));
  await page.evaluate((address) => {
    const form = document.createElement('form');
    form.method = 'post';
    form.action = address;
    document.body.append(form);
    form.submit();
  }, `${glintURL}/auth/oidc/${identityProvider.id}/link`);
  expect((await answered).status()).toBe(403);
  problems.expect(/error response: 403 .*\/link$/);
});

test('an address that another site sends someone to links nothing', async ({ page }) => {
  await page.goto(`${providerURL}/authorize`);
  await page.evaluate((address) => window.location.assign(address), `${glintURL}/auth/oidc/${identityProvider.id}/login?add`);
  await expect(page).toHaveURL(/\/account/);
  await expect(page.getByText("Your account isn't linked")).toBeVisible();
  await expect(page.getByText('Your account is linked')).toHaveCount(0);
});
