import {
  Avatar,
  Box,
  Menu,
  SegmentedControl,
  Text,
  UnstyledButton,
  useMantineColorScheme,
  type MantineColorScheme,
} from '@mantine/core';

import { useAppDispatch } from '../../store';
import { signOut, type CurrentUser } from './sessionSlice';

/** The signed-in user's initials, which open a menu to choose light or dark, and to sign out. */
export function UserMenu({ user }: { user: CurrentUser }) {
  const dispatch = useAppDispatch();
  const name = user.name || user.email || 'Account';
  const { colorScheme, setColorScheme } = useMantineColorScheme();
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
        <Menu.Divider />
        <Box px="xs" py={4}>
          <Text size="xs" c="dimmed" mb={4} id="theme-label">
            Theme
          </Text>
          {/* Mantine keeps the choice in this browser. System follows the computer's setting. */}
          <SegmentedControl
            aria-labelledby="theme-label"
            size="xs"
            fullWidth
            value={colorScheme}
            onChange={(value) => setColorScheme(value as MantineColorScheme)}
            data={[
              { value: 'light', label: 'Light' },
              { value: 'dark', label: 'Dark' },
              { value: 'auto', label: 'System' },
            ]}
          />
        </Box>
        <Menu.Divider />
        <Menu.Item onClick={() => void dispatch(signOut())}>Sign out</Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}
