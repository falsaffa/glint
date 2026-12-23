import { Alert, Button, Card, Center, Code, Loader, Stack, Text, Title } from '@mantine/core';
import { useEffect, useState } from 'react';

import { passkeyMessage, signInWithPasskey } from '../../api/passkeys';
import { isSetUp, listSignInProviders, signInUrl, type SignInProvider } from '../../api/signIn';

const errorMessages: Record<string, string> = {
  denied: "Your account doesn't have access to Glint. Ask your administrator to add you.",
  unavailable: "Glint couldn't reach the sign-in provider. Try again in a few minutes.",
  invite_link:
    "You're invited, but you need to open the link in your invitation to join. If you can't find it, ask an admin to send it again.",
  deactivated: 'Your Glint account is deactivated. Ask an admin to reactivate it.',
  not_set_up: "Glint isn't set up yet, so nobody can sign in. Whoever installed it has the link that sets it up.",
  set_up: 'Glint is set up already, so its setup link no longer works. Sign in instead.',
  link_invalid: "That link doesn't work. It may have been replaced by a newer one. Ask an admin for a new one.",
  link_expired: 'That link has expired. Ask an admin for a new one.',
  link_used: 'That link was used already. It works only once.',
  identity_taken: "That account is someone else's way into Glint, so it can't be yours too. Sign in with your own.",
};

// Why an invitation link didn't work.
const inviteMessages: Record<string, { title: string; message: string }> = {
  expired: { title: 'This invitation has expired', message: 'Ask an admin to send you a new one.' },
  used: { title: 'This invitation was used', message: 'If it was you, sign in below.' },
  invalid: {
    title: "This invitation link doesn't work",
    message: 'It may have been replaced by a newer one. Check for a newer email, or ask an admin to send it again.',
  },
  unavailable: {
    title: "Glint couldn't open your invitation",
    message: "Glint couldn't reach PocketID. Try the link again in a few minutes.",
  },
};

export function SignInPage() {
  const [providers, setProviders] = useState<SignInProvider[] | 'failed' | null>(null);
  // Unknown if Glint couldn't say, and then the page offers signing in.
  const [setUp, setSetUp] = useState<boolean | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [passkeyProblem, setPasskeyProblem] = useState<string | null>(null);
  const query = new URLSearchParams(window.location.search);
  const error = query.get('sign_in_error');
  const invite = query.get('invite_error');
  const inviteProblem = invite ? (inviteMessages[invite] ?? inviteMessages.invalid) : null;

  useEffect(() => {
    listSignInProviders().then(setProviders, () => setProviders('failed'));
    isSetUp().then(setSetUp, () => setSetUp(null));
  }, []);

  async function passkeySignIn() {
    setSigningIn(true);
    setPasskeyProblem(null);
    try {
      await signInWithPasskey();
      // The whole app starts again, signed in.
      window.location.assign('/');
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
          <div>
            <Title order={1} size="h2">
              Glint
            </Title>
            <Text c="dimmed">Sign in to continue</Text>
          </div>
          {error === 'not_invited' ? (
            <Alert color="red" title="You haven't been invited">
              Glint is invitation only. Ask an admin to invite{' '}
              {query.get('email') ? <Text span fw={500} inherit>{query.get('email')}</Text> : 'you'}, the email you
              signed in with.
            </Alert>
          ) : (
            error && (
              <Alert color="red" title="You're not signed in">
                {errorMessages[error] ?? 'Something went wrong while signing in. Try again.'}
              </Alert>
            )
          )}
          {inviteProblem && (
            <Alert color="orange" title={inviteProblem.title}>
              {inviteProblem.message}
            </Alert>
          )}
          {providers === null && <Loader size="sm" aria-label="Loading sign-in options" />}
          {providers === 'failed' && (
            <Alert color="red" title="Can't load sign-in options">
              Check that the server is running, then reload the page.
            </Alert>
          )}
          {passkeyProblem && (
            <Alert color="red" title="You're not signed in">
              {passkeyProblem}
            </Alert>
          )}
          <Button onClick={() => void passkeySignIn()} loading={signingIn} fullWidth>
            Sign in with a passkey
          </Button>
          {Array.isArray(providers) &&
            providers.map((provider) => (
              <Button key={provider.name} component="a" href={signInUrl(provider)} variant="default" fullWidth>
                Sign in with {provider.label}
              </Button>
            ))}
        </Stack>
      </Card>
    </Center>
  );
}
