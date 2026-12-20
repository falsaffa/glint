import { Button, Menu, Text } from '@mantine/core';

import { useAppDispatch } from '../../store';
import { signOut, type CurrentUser } from './sessionSlice';

export function UserMenu({ user }: { user: CurrentUser }) {
  const dispatch = useAppDispatch();
  return (
    <Menu position="bottom-end">
      <Menu.Target>
        <Button variant="subtle" color="gray">
          {user.name || user.email || 'Account'}
        </Button>
      </Menu.Target>
      <Menu.Dropdown>
        {user.email && (
          <Menu.Label>
            <Text size="xs">{user.email}</Text>
          </Menu.Label>
        )}
        <Menu.Item onClick={() => void dispatch(signOut())}>Sign out</Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}
