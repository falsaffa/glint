import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

import { chartThemes } from '../../charts/theme';
import { renderRoutes } from '../../test-utils';
import { ChartsTab } from './ChartsTab';

const api = vi.hoisted(() => ({ getChartColors: vi.fn(), updateChartColors: vi.fn() }));
vi.mock('../../api/clients', () => ({ chartClient: api, settingsClient: api }));
// The canvas isn't there in tests, and the preview is checked in a real browser.
vi.mock('./ColorPreview', () => ({
  ColorPreview: ({ mode, colors }: { mode: string; colors: { light: { palette: string[] } } }) => (
    <p>{`Preview in ${mode}: ${colors.light.palette[0]}`}</p>
  ),
}));

const none = Array<string>(8).fill('');
const set = (palette: string[], positive = '', negative = '') => ({ palette, positive, negative });
const only = (...colors: string[]) => [...colors, ...none.slice(colors.length)];

beforeEach(() => {
  api.getChartColors.mockReset().mockResolvedValue({ colors: { light: set(none) } });
  api.updateChartColors.mockReset().mockResolvedValue({});
});

const show = () => {
  const page = renderRoutes(
    [
      { path: '/', element: <ChartsTab /> },
      { path: '/other', element: <p>Elsewhere</p> },
    ],
    '/',
  );
  return page;
};
const color = (n: number) => screen.findByRole<HTMLInputElement>('textbox', { name: `Color ${n}` });
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const type = async (n: number, value: string) => fireEvent.change(await color(n), { target: { value } });

test('previews a color, and changes nothing until it’s saved', async () => {
  const { store } = show();
  expect((await color(1)).placeholder).toBe(chartThemes.light.palette[0]);
  expect(button('Save').disabled).toBe(true);
  await type(1, '#12355b');
  expect(screen.getByText('Preview in light: #12355b')).toBeTruthy();
  expect(screen.getByText('Lighter in dark mode')).toBeTruthy();
  expect(api.updateChartColors).not.toHaveBeenCalled();
  expect(store.getState().chartColors.colors.light.palette).toEqual(none);

  fireEvent.click(button('Save'));
  await waitFor(() =>
    expect(api.updateChartColors).toHaveBeenCalledWith({
      colors: { light: set(only('#12355b')), dark: undefined },
    }),
  );
  await waitFor(() => expect(store.getState().chartColors.colors.light.palette[0]).toBe('#12355b'));
  expect(button('Save').disabled).toBe(true);
});

test('keeps the changes when saving fails, and says why', async () => {
  api.updateChartColors.mockRejectedValue(new Error('offline'));
  const { store } = show();
  await type(1, '#12355b');
  fireEvent.click(button('Save'));
  await waitFor(() => expect(button('Save').disabled).toBe(false));
  expect(screen.getAllByRole('alert').length).toBeGreaterThan(0);
  expect((await color(1)).value).toBe('#12355b');
  expect(store.getState().chartColors.colors.light.palette).toEqual(none);
});

test('goes back to Glint’s colors, one at a time or all at once', async () => {
  api.getChartColors.mockResolvedValue({
    colors: { light: set(only('#12355b', '#0b7285')), dark: set(only('#88aacc')) },
  });
  show();
  await color(1);
  fireEvent.click(button('Use Glint’s color for Color 1'));
  expect((await color(1)).value).toBe('');
  expect((await color(2)).value).toBe('#0b7285');
  fireEvent.click(button('Discard'));
  expect((await color(1)).value).toBe('#12355b');

  fireEvent.click(button('Use Glint’s colors'));
  fireEvent.click(button('Save'));
  await waitFor(() =>
    expect(api.updateChartColors).toHaveBeenCalledWith({ colors: { light: set(none), dark: undefined } }),
  );
});

test('gives each mode its own colors, starting from the adjusted ones', async () => {
  show();
  await type(1, '#12355b');
  fireEvent.click(screen.getByRole('radio', { name: 'Choose each' }));
  expect((await color(1)).value).toBe('#12355b');
  fireEvent.click(screen.getByRole('radio', { name: 'Dark' }));
  const lighter = (await color(1)).value;
  expect(lighter).toMatch(/^#[0-9a-f]{6}$/);
  expect(lighter).not.toBe('#12355b');
  expect((await color(2)).placeholder).toBe(chartThemes.dark.palette[1]);

  await type(2, '#ff8787');
  fireEvent.click(button('Save'));
  await waitFor(() =>
    expect(api.updateChartColors).toHaveBeenCalledWith({
      colors: { light: set(only('#12355b')), dark: set(only(lighter, '#ff8787')) },
    }),
  );
  await waitFor(() => expect(button('Save').disabled).toBe(true));

  // One set again keeps the light colors.
  fireEvent.click(screen.getByRole('radio', { name: 'Same colors, adjusted by Glint' }));
  fireEvent.click(button('Save'));
  await waitFor(() =>
    expect(api.updateChartColors).toHaveBeenLastCalledWith({
      colors: { light: set(only('#12355b')), dark: undefined },
    }),
  );
});

test('adds colors past the eighth, which can be removed but not left empty', async () => {
  show();
  await color(8);
  fireEvent.click(button('Add a color'));
  fireEvent.click(button('Add a color'));
  expect((await color(9)).value).toMatch(/^#[0-9a-f]{6}$/);
  await type(9, '');
  expect(button('Save').disabled).toBe(true);
  await type(10, '#0b7285');
  fireEvent.click(button('Remove Color 9'));
  expect((await color(9)).value).toBe('#0b7285');
  expect(screen.queryByRole('textbox', { name: 'Color 10' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Remove Color 8' })).toBeNull();
  fireEvent.click(button('Save'));
  await waitFor(() =>
    expect(api.updateChartColors).toHaveBeenCalledWith({
      colors: { light: set([...none, '#0b7285']), dark: undefined },
    }),
  );
});

test('sets the positive and negative colors', async () => {
  const { store } = show();
  await color(1);
  fireEvent.change(screen.getByRole('textbox', { name: 'Positive' }), { target: { value: '#1971c2' } });
  fireEvent.change(screen.getByRole('textbox', { name: 'Negative' }), { target: { value: '#e8590c' } });
  fireEvent.click(button('Save'));
  await waitFor(() =>
    expect(api.updateChartColors).toHaveBeenCalledWith({
      colors: { light: set(none, '#1971c2', '#e8590c'), dark: undefined },
    }),
  );
  await waitFor(() => expect(store.getState().chartColors.colors.light.negative).toBe('#e8590c'));
});

test('takes only hex, and warns without refusing', async () => {
  show();
  await type(1, 'teal');
  expect(screen.getByText('Use hex, such as #12355b.')).toBeTruthy();
  expect(button('Save').disabled).toBe(true);
  await type(1, '#f47');
  expect((await color(1)).value).toBe('#ff4477');
  await type(1, '#f47230');
  expect(screen.getByText(/Colors 1 and 2 look alike/)).toBeTruthy();
  expect(button('Save').disabled).toBe(false);
});

test('asks before leaving with unsaved colors', async () => {
  const { router } = show();
  await type(1, '#12355b');
  void router.navigate('/other');
  fireEvent.click(await screen.findByRole('button', { name: 'Leave' }));
  expect(await screen.findByText('Elsewhere')).toBeTruthy();
});

test('can’t overwrite colors it couldn’t load', async () => {
  api.getChartColors.mockRejectedValue(new Error('offline'));
  show();
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
});
