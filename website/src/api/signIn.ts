export interface SignInProvider {
  name: string;
  label: string;
}

/** Lists the configured providers. Works without a session. */
export async function listSignInProviders(): Promise<SignInProvider[]> {
  const response = await fetch('/auth/providers');
  if (!response.ok) {
    throw new Error(`Listing sign-in providers failed with ${response.status}`);
  }
  return (await response.json()) as SignInProvider[];
}

export function signInUrl(provider: SignInProvider) {
  return `/auth/${provider.name}/login`;
}
