import { Button, Group, Modal, Stack, Text } from '@mantine/core';
import { useEffect } from 'react';
import { useBlocker } from 'react-router';

import { useAppDispatch, useAppSelector, useAppStore, type RootState } from '../../store';
import { newChartStarted } from '../query/querySlice';
import { editCancelled, hasDashboardChanges } from './dashboardSlice';

/**
 * Asks before leaving a dashboard with unsaved changes, whether to another page
 * or by reloading. The dashboard's own pages, such as its chart editor, keep
 * the draft, so going to them isn't leaving.
 */
export function DashboardLeaveGuard({
  dashboardId,
  alsoChanged = () => false,
  within = `/dashboards/${dashboardId}`,
  what = 'this dashboard',
}: {
  dashboardId: string;
  /** Other unsaved changes on the page, such as a chart in the editor. */
  alsoChanged?: (state: RootState) => boolean;
  /** Where going isn't leaving: the dashboard's own pages, which keep its draft. */
  within?: string;
  /** What the changes are to. */
  what?: string;
}) {
  const dispatch = useAppDispatch();
  const store = useAppStore();
  const unsaved = (state: RootState) => hasDashboardChanges(state.dashboard) || alsoChanged(state);
  const changed = useAppSelector(unsaved);
  const blocker = useBlocker(
    ({ nextLocation }) => !nextLocation.pathname.startsWith(within) && unsaved(store.getState()),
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
        <Text size="sm">Your changes to {what} will be lost.</Text>
        <Group justify="flex-end">
          <Button variant="default" onClick={() => blocker.reset?.()}>
            Stay
          </Button>
          <Button
            color="red"
            onClick={() => {
              dispatch(editCancelled());
              if (store.getState().query.editing) {
                dispatch(newChartStarted());
              }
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
