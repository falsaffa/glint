import { Alert, Button, Card, Center, Loader, Stack, Text, Title } from '@mantine/core';
import { useEffect, useState } from 'react';

import { listSignInProviders, signInUrl, type SignInProvider } from '../../api/signIn';

const errorMessages: Record<string, string> = {
  denied: "Your account doesn't have access to Glint. Ask your administrator to add you.",
  unavailable: "Glint couldn't reach the sign-in provider. Try again in a few minutes.",
};

export function SignInPage() {
  const [providers, setProviders] = useState<SignInProvider[] | 'failed' | null>(null);
  const error = new URLSearchParams(window.location.search).get('sign_in_error');

  useEffect(() => {
    listSignInProviders().then(setProviders, () => setProviders('failed'));
  }, []);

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
          {error && (
            <Alert color="red" title="You're not signed in">
              {errorMessages[error] ?? 'Something went wrong while signing in. Try again.'}
            </Alert>
          )}
          {providers === null && <Loader size="sm" aria-label="Loading sign-in options" />}
          {providers === 'failed' && (
            <Alert color="red" title="Can't load sign-in options">
              Check that the server is running, then reload the page.
            </Alert>
          )}
          {Array.isArray(providers) &&
            providers.map((provider) => (
              <Button key={provider.name} component="a" href={signInUrl(provider)} fullWidth>
                Sign in with {provider.label}
              </Button>
            ))}
        </Stack>
      </Card>
    </Center>
  );
}
