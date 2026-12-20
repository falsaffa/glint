import { AppShell, Group, Title } from '@mantine/core';

import { StatusCard } from './features/status/StatusCard';

export function App() {
  return (
    <AppShell header={{ height: 56 }} padding="md">
      <AppShell.Header>
        <Group h="100%" px="md">
          <Title order={1} size="h3">
            Glint
          </Title>
        </Group>
      </AppShell.Header>
      <AppShell.Main>
        <StatusCard />
      </AppShell.Main>
    </AppShell>
  );
}
