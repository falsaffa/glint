import { ActionIcon, Autocomplete, Button, MantineProvider, Menu, TextInput } from '@mantine/core';
import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { expect, test } from 'vitest';

import { forPasswordManagers } from './passwordManagers';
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

test('1Password skips text fields, except those that ask for it', () => {
  renderThemed(
    <>
      <TextInput label="Folder name" />
      <Autocomplete label="Column" />
      <TextInput {...forPasswordManagers} label="Your name" />
    </>,
  );
  const skipped = (name: string) => screen.getByLabelText(name, { selector: 'input' }).hasAttribute('data-1p-ignore');
  expect(['Folder name', 'Column', 'Your name'].map(skipped)).toEqual([true, true, false]);
});
