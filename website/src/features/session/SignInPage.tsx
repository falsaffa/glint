import { Button, Card, Center, Code, Group, Loader, Stack, Text, Title } from '@mantine/core';
import { useEffect, useState } from 'react';

import { passkeyMessage, signInWithPasskey } from '../../api/passkeys';
import { isSetUp, listSignInProviders, signInUrl, type SignInProvider } from '../../api/signIn';
import { Callout } from '../../components/Callout';
import { Brand, Mark } from '../../design/brand';

const errorMessages: Record<string, string> = {
  denied: "Your account doesn't have access to Glint. Ask your administrator to add you.",
  unavailable: "Glint couldn't reach the sign-in provider. Try again in a few minutes.",
  deactivated: 'Your Glint account is deactivated. Ask an admin to reactivate it.',
  not_set_up: "Glint isn't set up yet, so nobody can sign in. Whoever installed it has the link that sets it up.",
  set_up: 'Glint is set up already, so its setup link no longer works. Sign in instead.',
  link_invalid: "That link doesn't work. It may have been replaced by a newer one. Ask an admin for a new one.",
  link_expired: 'That link has expired. Ask an admin for a new one.',
  link_used: 'That link was used already. It works only once.',
  identity_taken: "That account is someone else's way into Glint, so it can't be yours too. Sign in with your own.",
};

const returnKey = 'glint.signInReturn';

/** Where the person was when they had to sign in, such as an AI app's approval page. */
function hereToReturnTo(): string | null {
  const { pathname, search } = window.location;
  return pathname === '/' ? null : pathname + search;
}

/**
 * Where to go after signing in with the provider, which always comes back to
 * /. It's forgotten once read, and only ever a path in Glint.
 */
export function takeReturnPath(): string | null {
  const back = sessionStorage.getItem(returnKey);
  sessionStorage.removeItem(returnKey);
  return back?.startsWith('/') && !back.startsWith('//') && !back.startsWith('/\\') ? back : null;
}

export function SignInPage() {
  const [providers, setProviders] = useState<SignInProvider[] | 'failed' | null>(null);
  // Unknown if Glint couldn't say, and then the page offers signing in.
  const [setUp, setSetUp] = useState<boolean | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [passkeyProblem, setPasskeyProblem] = useState<string | null>(null);
  const query = new URLSearchParams(window.location.search);
  const error = query.get('sign_in_error');

  useEffect(() => {
    listSignInProviders().then(setProviders, () => setProviders('failed'));
    isSetUp().then(setSetUp, () => setSetUp(null));
  }, []);

  async function passkeySignIn() {
    setSigningIn(true);
    setPasskeyProblem(null);
    try {
      await signInWithPasskey();
      // The whole app starts again, signed in, where they were.
      window.location.assign(hereToReturnTo() ?? '/');
    } catch (failure) {
      setPasskeyProblem(passkeyMessage(failure));
      setSigningIn(false);
    }
  }

  if (setUp === false) {
    return (
      <Center mih="100vh" p="md">
        <Card withBorder w="100%" maw={420} p="xl">
          <Stack>
            <Brand />
            <Title order={1} size="h2">
              Glint isn&apos;t set up yet
            </Title>
            <Text>
              Whoever installed Glint can run <Code>glint setup-link</Code> on its server to get the link that sets it
              up.
            </Text>
            <Text size="sm" c="dimmed">
              The link makes its first admin, who then invites everyone else.
            </Text>
          </Stack>
        </Card>
      </Center>
    );
  }

  return (
    <Center mih="100vh" p="md">
      <Card withBorder w="100%" maw={380} p="xl">
        <Stack>
          <Group gap="sm" wrap="nowrap">
            <Mark size={44} />
            <div>
              <Title order={1} size="h2">
                Glint
              </Title>
              <Text c="dimmed">Sign in to continue</Text>
            </div>
          </Group>
          {error === 'not_invited' ? (
            <Callout kind="error" title="You haven't been invited">
              Glint is invitation only. If you have an invitation, open its link to join. If not, ask an admin to
              invite {query.get('email') ? <Text span fw={500} inherit>{query.get('email')}</Text> : 'you'}, the
              email you signed in with.
            </Callout>
          ) : (
            error && (
              <Callout kind="error" title="You're not signed in">
                {errorMessages[error] ?? 'Something went wrong while signing in. Try again.'}
              </Callout>
            )
          )}
          {providers === null && <Loader size="sm" aria-label="Loading sign-in options" />}
          {providers === 'failed' && (
            <Callout kind="error" title="Can't load sign-in options">
              Check that the server is running, then reload the page.
            </Callout>
          )}
          {passkeyProblem && (
            <Callout kind="error" title="You're not signed in">
              {passkeyProblem}
            </Callout>
          )}
          <Button onClick={() => void passkeySignIn()} loading={signingIn} fullWidth>
            Sign in with a passkey
          </Button>
          {Array.isArray(providers) &&
            providers.map((provider) => (
              <Button
                key={provider.name}
                component="a"
                href={signInUrl(provider)}
                onClick={() => {
                  const here = hereToReturnTo();
                  if (here) {
                    sessionStorage.setItem(returnKey, here);
                  }
                }}
                variant="default"
                fullWidth
              >
                Sign in with {provider.label}
              </Button>
            ))}
        </Stack>
      </Card>
    </Center>
  );
}
