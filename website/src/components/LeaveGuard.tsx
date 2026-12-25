import { Button, Group, Modal, Stack, Text } from '@mantine/core';
import { useEffect } from 'react';
import { useBlocker } from 'react-router';

import { useAppSelector, useAppStore, type RootState } from '../store';

/**
 * Asks before leaving a page with unsaved changes, whether to another page or
 * by reloading. Going to a page within it, such as one that keeps its draft,
 * isn't leaving.
 */
export function LeaveGuard({
  unsaved,
  within,
  what,
  onLeave,
}: {
  /** Whether there are changes that leaving would lose. */
  unsaved: (state: RootState) => boolean;
  /** Where going isn't leaving. */
  within: string;
  /** What the changes are to. */
  what: string;
  /** Drops the changes, as the user chose to leave. */
  onLeave: () => void;
}) {
  const store = useAppStore();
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
              onLeave();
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
