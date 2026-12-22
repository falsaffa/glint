import { ActionIcon, Button, MantineProvider, Menu } from '@mantine/core';
import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { expect, test } from 'vitest';

import { theme } from './theme';

const renderThemed = (ui: ReactNode) => render(<MantineProvider theme={theme}>{ui}</MantineProvider>);

test('buttons with a surface lift, and those without one don’t', () => {
  renderThemed(
    <>
      <Button>Filled</Button>
      <Button variant="default">Default</Button>
      <Button variant="light">Light</Button>
      <Button variant="subtle">Subtle</Button>
      <Button variant="transparent">Transparent</Button>
      <ActionIcon variant="default" aria-label="Icon" />
      <ActionIcon variant="subtle" aria-label="Subtle icon" />
    </>,
  );
  const lifts = (name: string) => screen.getByRole('button', { name }).classList.contains('glint-lift');
  expect(['Filled', 'Default', 'Light', 'Icon'].filter(lifts)).toEqual(['Filled', 'Default', 'Light', 'Icon']);
  expect(['Subtle', 'Transparent', 'Subtle icon'].filter(lifts)).toEqual([]);
});

test('menus float', () => {
  renderThemed(
    <Menu opened>
      <Menu.Target>
        <Button>Open</Button>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Item>Rename…</Menu.Item>
      </Menu.Dropdown>
    </Menu>,
  );
  expect(screen.getByRole('menu').classList.contains('glint-floating')).toBe(true);
});
