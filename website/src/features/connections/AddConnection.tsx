import { Button, Text } from '@mantine/core';
import { Link } from 'react-router';

import { useIsAdmin } from '../session/useIsAdmin';

/**
 * Where there are no connections the user can query: admins add one, and
 * everyone else asks them for Can query on one, or to add one.
 */
export function AddConnection() {
  const isAdmin = useIsAdmin();
  return isAdmin ? (
    <Button component={Link} to="/settings/connections/new">
      Add connection
    </Button>
  ) : (
    <Text size="sm" c="dimmed">
      {noQueryableConnection}
    </Text>
  );
}

/** Why someone who isn't an admin has no database to query. */
export const noQueryableConnection =
  'You can’t query any databases yet. Ask an admin for Can query on one, or to add yours.';
