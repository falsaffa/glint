import { Badge, Button, Card, Group, Loader, Stack, Text, Title } from '@mantine/core';
import { useEffect } from 'react';

import { Callout } from '../../components/Callout';
import { useAppDispatch, useAppSelector } from '../../store';
import { fetchStatus } from './statusSlice';

export function StatusCard() {
  const dispatch = useAppDispatch();
  const status = useAppSelector((state) => state.status);

  useEffect(() => {
    void dispatch(fetchStatus());
  }, [dispatch]);

  return (
    <Card withBorder maw={420}>
      <Stack>
        <Title order={2} size="h4">
          System status
        </Title>
        {status.phase === 'loading' && <Loader size="sm" aria-label="Loading status" />}
        {status.phase === 'failed' && (
          <Callout kind="error" title="Can't reach the Glint server">
            Check that the server is running, then try again.
          </Callout>
        )}
        {status.phase === 'loaded' && (
          <>
            <StatusRow label="Server" ok />
            <StatusRow label="Database" ok={status.databaseOk} />
            <StatusRow label="Queue" ok={status.queueOk} />
          </>
        )}
        <Button
          variant="default"
          disabled={status.phase === 'loading'}
          onClick={() => void dispatch(fetchStatus())}
        >
          Check again
        </Button>
      </Stack>
    </Card>
  );
}

function StatusRow({ label, ok }: { label: string; ok: boolean }) {
  return (
    <Group justify="space-between">
      <Text>{label}</Text>
      <Badge color={ok ? 'green' : 'red'} variant="light">
        {ok ? 'Working' : 'Unavailable'}
      </Badge>
    </Group>
  );
}
