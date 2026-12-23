import type { APIRequestContext } from '@playwright/test';

import { admin, glintURL } from './settings.ts';

/** Calls an API method, such as "ChartService/CreateChart", as whoever is signed in. */
export async function call<T>(request: APIRequestContext, method: string, body: object = {}): Promise<T> {
  const response = await request.post(`${glintURL}/glint.v1.${method}`, { data: body });
  if (!response.ok()) {
    throw new Error(`${method} failed with ${response.status()}: ${await response.text()}`);
  }
  return (await response.json()) as T;
}

/** Signs in through the real redirects, without opening a browser. */
export async function signIn(request: APIRequestContext, person = admin) {
  const start = await request.get(`${glintURL}/auth/pocketid/login`, { maxRedirects: 0 });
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
