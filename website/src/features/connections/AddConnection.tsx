import { Button, Text } from '@mantine/core';
import { Link } from 'react-router';

import { useIsAdmin } from '../session/useIsAdmin';

/** Where there are no connections: admins add one, and everyone else asks them to. */
export function AddConnection() {
  const isAdmin = useIsAdmin();
  return isAdmin ? (
    <Button component={Link} to="/settings/connections/new">
      Add connection
    </Button>
  ) : (
    <Text size="sm" c="dimmed">
      Only admins add connections. Ask one to add yours.
    </Text>
  );
}
