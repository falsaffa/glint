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

/** Links the provider's account to whoever is signed in. */
export function linkProviderUrl(provider: SignInProvider) {
  return `/auth/oidc/${provider.name}/login?add`;
}
