import { Button, Group, Modal, Stack, Text } from '@mantine/core';
import { useEffect } from 'react';
import { useBlocker } from 'react-router';

import { useAppDispatch, useAppSelector, useAppStore } from '../../store';
import { hasChanges } from './changes';
import { newChartStarted } from './querySlice';

/** Asks before leaving a chart with changes, whether to another page or by reloading. */
export function LeaveGuard() {
  const dispatch = useAppDispatch();
  const store = useAppStore();
  const changed = useAppSelector(hasChanges);
  // The state is read as the page changes, since saving and then opening the saved chart happen together.
  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    const state = store.getState();
    const stays =
      nextLocation.pathname === currentLocation.pathname ||
      // A new chart switches database by changing the address.
      (!state.query.saved && !state.query.shown && nextLocation.pathname.startsWith('/query'));
    return !stays && hasChanges(state);
  });

  useEffect(() => {
    if (!changed) {
      return;
    }
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [changed]);

  const saved = store.getState().query.saved;
  return (
    <Modal opened={blocker.state === 'blocked'} onClose={() => blocker.reset?.()} title="Leave without saving?">
      <Stack>
        <Text size="sm">
          {saved ? 'Your changes to this chart will be lost.' : 'This chart isn’t saved, so it will be lost.'}
        </Text>
        <Group justify="flex-end">
          <Button variant="default" onClick={() => blocker.reset?.()}>
            Stay
          </Button>
          <Button
            color="red"
            onClick={() => {
              blocker.proceed?.();
              dispatch(newChartStarted());
            }}
          >
            Leave
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
