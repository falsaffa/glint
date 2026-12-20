import { Alert, AppShell, Button, Center, Group, Loader, Stack, Title } from '@mantine/core';
import { useEffect } from 'react';

import { fetchCurrentUser } from './features/session/sessionSlice';
import { SignInPage } from './features/session/SignInPage';
import { UserMenu } from './features/session/UserMenu';
import { StatusCard } from './features/status/StatusCard';
import { useAppDispatch, useAppSelector } from './store';

export function App() {
  const dispatch = useAppDispatch();
  const session = useAppSelector((state) => state.session);

  useEffect(() => {
    void dispatch(fetchCurrentUser());
  }, [dispatch]);

  if (session.phase === 'loading') {
    return (
      <Center mih="100vh">
        <Loader aria-label="Loading Glint" />
      </Center>
    );
  }
  if (session.phase === 'failed') {
    return (
      <Center mih="100vh" p="md">
        <Alert color="red" title="Can't reach the Glint server">
          <Stack align="flex-start">
            Check that the server is running, then try again.
            <Button size="xs" onClick={() => void dispatch(fetchCurrentUser())}>
              Try again
            </Button>
          </Stack>
        </Alert>
      </Center>
    );
  }
  if (session.phase === 'signedOut') {
    return <SignInPage />;
  }

  return (
    <AppShell header={{ height: 56 }} padding="md">
      <AppShell.Header>
        <Group h="100%" px="md" justify="space-between">
          <Title order={1} size="h3">
            Glint
          </Title>
          <UserMenu user={session.user} />
        </Group>
      </AppShell.Header>
      <AppShell.Main>
        {session.signOutFailed && (
          <Alert color="red" title="You're still signed in" mb="md">
            Signing out didn't work. Try again.
          </Alert>
        )}
        <StatusCard />
      </AppShell.Main>
    </AppShell>
  );
}
