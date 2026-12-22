import { MantineProvider } from '@mantine/core';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

import { theme } from '../design/theme';
import { ToggleIconButton } from './ToggleIconButton';

const star = (
  <svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor">
    <path d="M12 3l3 6 6 1-4.5 4 1 6-5.5-3-5.5 3 1-6L3 10l6-1z" />
  </svg>
);

test('turns on and off, and says which it is', () => {
  const onChange = vi.fn();
  const { rerender } = render(
    <MantineProvider theme={theme}>
      <ToggleIconButton label="Favorite" on={false} onChange={onChange} icon={star} />
    </MantineProvider>,
  );
  const button = screen.getByRole('button', { name: 'Favorite' });
  expect(button.getAttribute('aria-pressed')).toBe('false');
  fireEvent.click(button);
  expect(onChange).toHaveBeenCalledWith(true);

  rerender(
    <MantineProvider theme={theme}>
      <ToggleIconButton label="Favorite" on onChange={onChange} icon={star} />
    </MantineProvider>,
  );
  expect(button.getAttribute('aria-pressed')).toBe('true');
});

test('disabled, it says why, and clicking does nothing', async () => {
  const onChange = vi.fn();
  render(
    <MantineProvider theme={theme}>
      <ToggleIconButton
        label="Favorite"
        on={false}
        onChange={onChange}
        icon={star}
        disabledReason="Only Editors can mark favorites."
      />
    </MantineProvider>,
  );
  const button = screen.getByRole('button', { name: 'Favorite' });
  expect(button.getAttribute('aria-disabled')).toBe('true');
  expect(button.getAttribute('aria-description')).toBe('Only Editors can mark favorites.');
  fireEvent.click(button);
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.mouseEnter(button);
  expect(await screen.findByText('Only Editors can mark favorites.')).toBeTruthy();
});
