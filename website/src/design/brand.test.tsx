import { Button, Loader, MantineProvider } from '@mantine/core';
import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { expect, test } from 'vitest';

import { baseTheme } from './base';
import { Brand } from './brand';
import { theme } from './theme';

const renderThemed = (ui: ReactNode, use = theme) => render(<MantineProvider theme={use}>{ui}</MantineProvider>);
const dots = (loader: Element) => loader.querySelectorAll('.glint-loader-dot').length;

test.each([
  ['the website', theme],
  ['the page in AI apps', baseTheme],
])('every loader on %s is Glint’s', (_, use) => {
  renderThemed(<Loader aria-label="Loading charts" />, use);
  const loader = screen.getByRole('progressbar', { name: 'Loading charts' });
  expect(loader.classList.contains('glint-loader')).toBe(true);
  expect(loader.querySelector('.glint-loader-star')).toBeTruthy();
});

test('a small loader has fewer dots', () => {
  renderThemed(
    <>
      {([undefined, 'md', 'lg', 30, 'sm', 'xs', 12] as const).map((size) => (
        <Loader key={String(size)} size={size} aria-label={`Size ${size}`} />
      ))}
    </>,
  );
  const drawn = (size: unknown) => dots(screen.getByLabelText(`Size ${size}`));
  expect([undefined, 'md', 'lg', 30].map(drawn)).toEqual([27, 27, 27, 27]);
  expect(['sm', 'xs', 12].map(drawn)).toEqual([5, 5, 5]);
});

test('a button that’s loading shows it small, in the button’s color, and keeps its name', () => {
  renderThemed(<Button loading>Save</Button>);
  const loader = screen.getByRole('button', { name: 'Save' }).querySelector('.glint-loader')!;
  expect(dots(loader)).toBe(5);
  expect(loader.classList.contains('glint-loader-tinted')).toBe(true);
  expect(loader.getAttribute('aria-hidden')).toBe('true');
});

test('a loader without a color of its own keeps Glint’s', () => {
  renderThemed(<Loader aria-label="Loading" />);
  expect(screen.getByLabelText('Loading').classList.contains('glint-loader-tinted')).toBe(false);
});

test('Glint’s name is text, beside a mark that says nothing itself', () => {
  const { container } = renderThemed(<Brand />);
  expect(screen.getByText('Glint')).toBeTruthy();
  expect(container.querySelector('svg')!.getAttribute('aria-hidden')).toBe('true');
});
