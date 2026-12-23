import type { APIRequestContext } from '@playwright/test';

import { admin, glintURL, identityProvider } from './settings.ts';

/** Calls an API method, such as "ChartService/CreateChart", as whoever is signed in. */
export async function call<T>(request: APIRequestContext, method: string, body: object = {}): Promise<T> {
  const response = await request.post(`${glintURL}/glint.v1.${method}`, { data: body });
  if (!response.ok()) {
    throw new Error(`${method} failed with ${response.status()}: ${await response.text()}`);
  }
  return (await response.json()) as T;
}

/**
 * Signs in through the real redirects, without opening a browser. Joining
 * begins at an invitation's link, and goes on with the provider, as the
 * invitation's page does.
 */
export async function signIn(request: APIRequestContext, person = admin, from = `${glintURL}/auth/oidc/${identityProvider.id}/login`) {
  const invitation = /\/invite\/([\w-]+)$/.exec(from);
  if (invitation) {
    from = `${glintURL}/auth/oidc/${identityProvider.id}/login?invite=${invitation[1]}`;
  }
  const start = await request.get(from, { maxRedirects: 0 });
  const location = start.headers().location;
  if (!location) {
    throw new Error(`Glint didn't start signing in: ${start.status()}`);
  }
  const authorize = new URL(location);
  authorize.searchParams.set('email', person.email);
  authorize.searchParams.set('name', person.name);
  await request.get(authorize.href);
  await call(request, 'SessionService/GetCurrentUser');
}
