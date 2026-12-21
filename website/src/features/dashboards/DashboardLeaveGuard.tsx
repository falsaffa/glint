import { Button, Group, Modal, Stack, Text } from '@mantine/core';
import { useEffect } from 'react';
import { useBlocker } from 'react-router';

import { useAppDispatch, useAppSelector, useAppStore } from '../../store';
import { editCancelled, hasDashboardChanges } from './dashboardSlice';

/**
 * Asks before leaving a dashboard with unsaved changes, whether to another page
 * or by reloading. The dashboard's own pages, such as its chart editor, keep
 * the draft, so going to them isn't leaving.
 */
export function DashboardLeaveGuard({ dashboardId }: { dashboardId: string }) {
  const dispatch = useAppDispatch();
  const store = useAppStore();
  const changed = useAppSelector((s) => hasDashboardChanges(s.dashboard));
  const blocker = useBlocker(
    ({ nextLocation }) =>
      !nextLocation.pathname.startsWith(`/dashboards/${dashboardId}`) &&
      hasDashboardChanges(store.getState().dashboard),
  );

  useEffect(() => {
    if (!changed) {
      return;
    }
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [changed]);

  return (
    <Modal opened={blocker.state === 'blocked'} onClose={() => blocker.reset?.()} title="Leave without saving?">
      <Stack>
        <Text size="sm">Your changes to this dashboard will be lost.</Text>
        <Group justify="flex-end">
          <Button variant="default" onClick={() => blocker.reset?.()}>
            Stay
          </Button>
          <Button
            color="red"
            onClick={() => {
              dispatch(editCancelled());
              blocker.proceed?.();
            }}
          >
            Leave
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
