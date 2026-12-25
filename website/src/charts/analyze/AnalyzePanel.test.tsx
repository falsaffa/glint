import { MantineProvider } from '@mantine/core';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, expect, test, vi } from 'vitest';

import { sampleData } from '../samples/data';
import type { ChartConfig, SeriesChartConfig } from '../config';
import type { ChartData } from '../resolve';
import { firstSettings, type AnalyzeSettings } from './analysis';
import { AnalyzePanel } from './AnalyzePanel';
import { dailySales } from './dailySales';

const { loadEngine } = vi.hoisted(() => ({ loadEngine: vi.fn() }));
vi.mock('./engine', async (original) => ({ ...(await original<typeof import('./engine')>()), loadEngine }));

beforeEach(async () => {
  const { testEngine } = await import('./testEngine');
  loadEngine.mockReset().mockResolvedValue(testEngine);
});

const line: SeriesChartConfig = {
  version: 1,
  type: 'series',
  x: { column: 'day' },
  series: [{ type: 'line', column: 'sales' }],
};

function show(config: ChartConfig, data: ChartData, initial: Partial<AnalyzeSettings> = {}) {
  const chosen = vi.fn();
  function Page() {
    const [settings, setSettings] = useState<AnalyzeSettings>({ ...firstSettings, ...initial });
    return (
      <MantineProvider env="test">
        <AnalyzePanel
          config={config}
          data={data}
          settings={settings}
          onChange={(next) => {
            chosen(next);
            setSettings(next);
          }}
          keep={null}
        />
      </MantineProvider>
    );
  }
  render(<Page />);
  return chosen;
}

const checked = (name: string | RegExp) => (screen.getByRole('switch', { name }) as HTMLInputElement).checked;

test('shows the numbers, with nothing drawn until someone asks', async () => {
  show(line, dailySales({ days: 98 }));
  const trend = await screen.findByRole('table', { name: 'Trend line' });
  expect(within(trend).getAllByRole('rowheader').map(({ textContent }) => textContent)).toEqual(['Start to end', 'Slope', 'R²']);
  expect(within(screen.getByRole('table', { name: 'Range' })).getByText('Values inside')).toBeTruthy();
  expect(within(screen.getByRole('table', { name: 'Summary' })).getByText('Standard deviation')).toBeTruthy();
  expect(screen.getAllByRole('heading').map(({ textContent }) => textContent)).toEqual(['Lines', 'Trend line', 'Range', 'Summary']);
  for (const name of ['Average', 'Median', 'Trend line', 'Range', 'Circle values outside it', /^Leave out the last value/]) {
    expect(checked(name)).toBe(false);
  }
});

test('switches choose the lines, in the same order however they’re turned on', async () => {
  const chosen = show(line, dailySales({ days: 98 }));
  await screen.findByRole('table', { name: 'Summary' });
  for (const name of ['Median', 'Range', 'Trend line']) {
    fireEvent.click(screen.getByRole('switch', { name }));
    expect(checked(name)).toBe(true);
  }
  expect(chosen).toHaveBeenLastCalledWith(expect.objectContaining({ show: ['range', 'trend', 'median'] }));
  fireEvent.click(screen.getByRole('switch', { name: 'Range' }));
  expect(chosen).toHaveBeenLastCalledWith(expect.objectContaining({ show: ['trend', 'median'] }));
});

test('percentiles are typed or chosen, and their values show', async () => {
  const chosen = show(line, dailySales({ days: 98 }));
  const input = await screen.findByRole('combobox', { name: 'Percentiles' });
  act(() => input.focus());
  for (const typed of ['90th', '25%', '100']) {
    fireEvent.change(input, { target: { value: typed } });
    fireEvent.keyDown(input, { key: 'Enter' });
  }
  expect(chosen).toHaveBeenLastCalledWith(expect.objectContaining({ percentiles: [25, 90] }));
  const values = within(await screen.findByRole('list', { name: 'Values at the percentiles' })).getAllByRole('listitem');
  expect(values.map(({ textContent }) => textContent)).toEqual([expect.stringMatching(/^25th [\d,]+$/), expect.stringMatching(/^90th [\d,]+$/)]);
});

test('a range that holds more is wider', async () => {
  show(line, dailySales({ days: 98 }));
  const width = async () => {
    const row = within(await screen.findByRole('table', { name: 'Range' })).getByRole('row', { name: /^Width/ });
    return Number(/\((\d+)%/.exec(row.textContent)![1]);
  };
  const at95 = await width();
  fireEvent.click(screen.getByRole('radio', { name: '99%' }));
  await waitFor(async () => expect(await width()).toBeGreaterThan(at95));
  fireEvent.click(screen.getByRole('radio', { name: '90%' }));
  await waitFor(async () => expect(await width()).toBeLessThan(at95));
});

test('R² and the range are explained, by keyboard too', async () => {
  show(line, dailySales({ days: 98 }));
  const info = await screen.findByRole('img', { name: 'What R² means' });
  expect(screen.queryByText(/values are close to the line, so it describes them well/)).toBeNull();
  expect(info.tabIndex).toBe(0);
  fireEvent.focus(info);
  expect(await screen.findByText(/values are close to the line, so it describes them well/)).toBeTruthy();
  fireEvent.blur(info);
  fireEvent.focus(screen.getByRole('img', { name: 'What the range means' }));
  expect(await screen.findByText(/a few values are far from the rest/)).toBeTruthy();
});

test('the last value can be left out', async () => {
  show(line, dailySales({ days: 98 }));
  const count = () => within(screen.getByRole('table', { name: 'Summary' })).getByRole('row', { name: /^Values/ }).textContent;
  await screen.findByRole('table', { name: 'Summary' });
  expect(count()).toBe('Values98');
  fireEvent.click(screen.getByRole('switch', { name: /^Leave out the last value/ }));
  expect(count()).toBe('Values97');
  expect(screen.getByText('Sunday, June 7 is left out.')).toBeTruthy();
});

test('few values still have numbers, and what can’t be drawn has no switch', async () => {
  show(line, dailySales({ days: 2 }));
  expect(await screen.findByText('A range needs 3 values, and there are only 2.')).toBeTruthy();
  expect(screen.getByRole('switch', { name: 'Trend line' })).toBeTruthy();
  expect(screen.queryByRole('switch', { name: 'Range' })).toBeNull();
  expect(screen.queryByRole('switch', { name: 'Circle values outside it' })).toBeNull();
});

test('a stacked series has its numbers, but no lines', async () => {
  show({ ...line, series: [{ type: 'bar', column: 'sales', stack: 'a' }] }, dailySales({ days: 98 }));
  expect(await screen.findByRole('table', { name: 'Trend line' })).toBeTruthy();
  expect(screen.getByText(/This series is stacked/)).toBeTruthy();
  expect(screen.getAllByRole('switch').map((item) => item.closest('label, div')?.textContent ?? '')).toHaveLength(1);
});

test('a menu chooses the series, by its name on the chart', async () => {
  const config: SeriesChartConfig = {
    version: 1,
    type: 'series',
    x: { column: 'week' },
    series: [{ type: 'bar', column: 'revenue', splitBy: { column: 'quarter', names: { Q2: 'Spring' } } }],
  };
  const chosen = show(config, sampleData);
  fireEvent.click(await screen.findByRole('combobox', { name: 'Series' }));
  fireEvent.click(await screen.findByRole('option', { name: 'Spring' }));
  await waitFor(() => expect(chosen).toHaveBeenLastCalledWith({ ...firstSettings, series: 0, group: 'Q2' }));
});

test('a series that is gone gives way to the first', async () => {
  show(line, dailySales({ days: 98 }), { series: 4, group: 'East' });
  expect(await screen.findByRole('table', { name: 'Summary' })).toBeTruthy();
});

test('other charts say what it works with, and load nothing', () => {
  show({ version: 1, type: 'pie', slices: { column: 'day' }, value: { column: 'sales' } }, dailySales({ days: 5 }));
  expect(screen.getByText(/works with bar and line charts/)).toBeTruthy();
  expect(loadEngine).not.toHaveBeenCalled();
});

test('a failed download can be tried again', async () => {
  loadEngine.mockRejectedValueOnce(new Error('offline'));
  show(line, dailySales({ days: 98 }));
  fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('table', { name: 'Summary' })).toBeTruthy();
});
