import type { Page } from '@playwright/test';

/**
 * Gives the page a device that keeps passkeys, as a phone or laptop would. It
 * checks it's the person, as a fingerprint would, without anyone there.
 * Chromium's virtual authenticator does this.
 */
export async function addPasskeyDevice(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
}
