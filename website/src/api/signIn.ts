export interface SignInProvider {
  name: string;
  label: string;
  /** What Glint calls the provider in people's linked identities. */
  issuer: string;
}

/** Lists the configured providers. Works without a session. */
export async function listSignInProviders(): Promise<SignInProvider[]> {
  const response = await fetch('/auth/providers');
  if (!response.ok) {
    throw new Error(`Listing sign-in providers failed with ${response.status}`);
  }
  return (await response.json()) as SignInProvider[];
}

/** Whether Glint has its first Admin yet. Works without a session. */
export async function isSetUp(): Promise<boolean> {
  const response = await fetch('/auth/setup');
  if (!response.ok) {
    throw new Error(`Checking whether Glint is set up failed with ${response.status}`);
  }
  return ((await response.json()) as { setUp: boolean }).setUp;
}

/** Signs in with the provider. With a setup link's, sign-in link's, or invitation's token, it uses that link. */
export function signInUrl(provider: SignInProvider, link?: { setup: string } | { link: string } | { invite: string }) {
  const url = `/auth/oidc/${provider.name}/login`;
  if (!link) {
    return url;
  }
  return `${url}?${new URLSearchParams(link as Record<string, string>)}`;
}

/** Why linking a provider's account couldn't start. The page explains it with linkMessage. */
export class LinkError extends Error {
  constructor(readonly reason: string) {
    super(`link: ${reason}`);
  }
}

export function linkMessage(failure: unknown, provider: SignInProvider): string {
  switch (failure instanceof LinkError ? failure.reason : 'failed') {
    case 'signed_out':
      return "You're signed out. Sign in again, then link it.";
    case 'unavailable':
      return `Glint couldn't reach ${provider.label}. Try again in a moment.`;
  }
  return 'Something went wrong while linking it. Try again.';
}

/**
 * Starts linking the provider's account to whoever is signed in, and returns
 * the provider's address to go to. Only a page of Glint's own can start it, so
 * no other site can link an account for someone.
 */
export async function startLinkingProvider(provider: SignInProvider): Promise<string> {
  const response = await fetch(`/auth/oidc/${provider.name}/link`, { method: 'POST' });
  const body = (await response.json().catch(() => ({}))) as { url?: string; error?: string };
  if (!response.ok || !body.url) {
    throw new LinkError(body.error ?? 'failed');
  }
  return body.url;
}
