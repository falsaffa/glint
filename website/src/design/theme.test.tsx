import { ActionIcon, Button, MantineProvider, Menu } from '@mantine/core';
import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { expect, test } from 'vitest';

import { theme } from './theme';

const renderThemed = (ui: ReactNode) => render(<MantineProvider theme={theme}>{ui}</MantineProvider>);

test('buttons with a surface lift, those without one don’t, and icon buttons always do', () => {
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
  expect(['Filled', 'Default', 'Light'].filter(lifts)).toEqual(['Filled', 'Default', 'Light']);
  expect(['Subtle', 'Transparent'].filter(lifts)).toEqual([]);
  // Icon buttons lift whatever their variant, since each is one small target.
  expect(['Icon', 'Subtle icon'].filter(lifts)).toEqual(['Icon', 'Subtle icon']);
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
