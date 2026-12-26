import { MantineProvider } from '@mantine/core';
import { render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

import { theme } from '../design/theme';
import { Callout, type CalloutKind } from './Callout';

const kinds: [CalloutKind, string][] = [
  ['error', 'red'],
  ['warning', 'yellow'],
  ['info', 'blue'],
  ['success', 'green'],
];

test('each kind has its own color and its own icon', () => {
  render(
    <MantineProvider theme={theme}>
      {kinds.map(([kind]) => (
        <Callout key={kind} kind={kind} title={kind}>
          Something to know
        </Callout>
      ))}
    </MantineProvider>,
  );
  const icons = kinds.map(([kind, color]) => {
    const callout = screen.getByRole('alert', { name: kind });
    expect(callout.style.getPropertyValue('--alert-color')).toContain(`-${color}-`);
    const icon = callout.querySelector('svg');
    expect(icon?.getAttribute('aria-hidden')).toBe('true');
    return icon?.innerHTML;
  });
  expect(new Set(icons).size).toBe(4);
});

test('it can be closed, and has its icon without a title too', () => {
  const onClose = vi.fn();
  render(
    <MantineProvider theme={theme}>
      <Callout kind="info" withCloseButton closeButtonLabel="Dismiss" onClose={onClose}>
        Something to know
      </Callout>
    </MantineProvider>,
  );
  expect(screen.getByRole('alert').querySelector('svg')).toBeTruthy();
  screen.getByRole('button', { name: 'Dismiss' }).click();
  expect(onClose).toHaveBeenCalledOnce();
});
