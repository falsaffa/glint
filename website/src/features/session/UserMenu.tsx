import {
  Avatar,
  Group,
  Menu,
  Text,
  UnstyledButton,
  useMantineColorScheme,
  type MantineColorScheme,
} from '@mantine/core';

import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';

import { useAppDispatch, useAppSelector } from '../../store';
import { fetchAppsEnabled } from './appsSlice';
import { ConnectAppDialog } from './ConnectAppDialog';
import { signOut, type CurrentUser } from './sessionSlice';

const themes: { value: MantineColorScheme; label: string }[] = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  // Follows the computer's setting.
  { value: 'auto', label: 'System' },
];

/** The signed-in user's initials, which open a menu to choose light or dark, open their Account, connect AI apps, and sign out. */
export function UserMenu({ user }: { user: CurrentUser }) {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const name = user.name || user.email || 'Account';
  const { colorScheme, setColorScheme } = useMantineColorScheme();
  // The theme choices open on hover, the arrow key, or a click. A click only opens them,
  // since the pointer has usually opened them by hovering on its way.
  const [themesOpen, setThemesOpen] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const appsEnabled = useAppSelector((state) => state.apps.enabled);
  useEffect(() => {
    void dispatch(fetchAppsEnabled());
  }, [dispatch]);
  return (
    <>
      <Menu position="bottom-end" onOpen={() => void dispatch(fetchAppsEnabled())} onClose={() => setThemesOpen(false)}>
        <Menu.Target>
          <UnstyledButton className="glint-lift" aria-label={name} title={name} style={{ borderRadius: '50%' }}>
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
          {/* Mantine keeps the choice in this browser. */}
          <Menu.Sub position="left-start" opened={themesOpen} onChange={setThemesOpen}>
            <Menu.Sub.Target>
              <Menu.Sub.Item
                onClick={() => setThemesOpen(true)}
                rightSection={
                  <Group gap={6} wrap="nowrap">
                    <Text size="xs" c="dimmed">
                      {themes.find((theme) => theme.value === colorScheme)?.label}
                    </Text>
                    <span aria-hidden>‹</span>
                  </Group>
                }
              >
                Theme
              </Menu.Sub.Item>
            </Menu.Sub.Target>
            <Menu.Sub.Dropdown>
              <Menu.RadioGroup value={colorScheme} onChange={(value) => setColorScheme(value as MantineColorScheme)}>
                {themes.map(({ value, label }) => (
                  <Menu.RadioItem key={value} value={value} closeMenuOnClick>
                    {label}
                  </Menu.RadioItem>
                ))}
              </Menu.RadioGroup>
            </Menu.Sub.Dropdown>
          </Menu.Sub>
          <Menu.Divider />
          <Menu.Item onClick={() => void navigate('/account')}>Account</Menu.Item>
          {/* Only while an admin has AI apps turned on, in Settings › AI. */}
          {appsEnabled && (
            <>
              <Menu.Item onClick={() => setConnecting(true)}>Connect AI apps (MCP)</Menu.Item>
              <Menu.Divider />
            </>
          )}
          <Menu.Item onClick={() => void dispatch(signOut())}>Sign out</Menu.Item>
        </Menu.Dropdown>
      </Menu>
      {connecting && <ConnectAppDialog onClose={() => setConnecting(false)} />}
    </>
  );
}
