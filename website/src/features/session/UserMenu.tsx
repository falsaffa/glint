import { Avatar, Menu, Text, UnstyledButton } from '@mantine/core';

import { useAppDispatch } from '../../store';
import { signOut, type CurrentUser } from './sessionSlice';

/** The signed-in user's initials, which open a menu to sign out. */
export function UserMenu({ user }: { user: CurrentUser }) {
  const dispatch = useAppDispatch();
  const name = user.name || user.email || 'Account';
  return (
    <Menu position="bottom-end">
      <Menu.Target>
        <UnstyledButton aria-label={name} title={name} style={{ borderRadius: '50%' }}>
          <Avatar name={name} color="initials" size={34} />
        </UnstyledButton>
      </Menu.Target>
      <Menu.Dropdown>
        {user.name && (
          <Menu.Label>
            <Text size="sm" fw={500} c="var(--mantine-color-text)">
              {user.name}
            </Text>
          </Menu.Label>
        )}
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
