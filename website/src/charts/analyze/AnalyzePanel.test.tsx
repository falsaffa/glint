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

type Keep = Parameters<typeof AnalyzePanel>[0]['keep'];

function show(config: ChartConfig, data: ChartData, initial: Partial<AnalyzeSettings> = {}, keep: Keep = null) {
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
          keep={keep}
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
  fireEvent.click(await screen.findByRole('switch', { name: 'Median' }));
  expect(chosen).toHaveBeenLastCalledWith({ series: 0, group: 'Q2', show: ['median'] });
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

test('keeping the lines and leaving out the last value come first', async () => {
  show(line, dailySales({ days: 98 }), {}, { on: false, onChange: () => {} });
  await screen.findByRole('table', { name: 'Summary' });
  const names = screen.getAllByRole('switch').map((item) => (item as HTMLInputElement).labels?.[0]?.textContent);
  expect(names.slice(0, 2)).toEqual([expect.stringMatching(/^Keep on the chart/), expect.stringMatching(/^Leave out the last value/)]);
});

const two: SeriesChartConfig = { ...line, series: [...line.series, { type: 'line', column: 'visits' }] };
const twoData = (() => {
  const { columns, rows } = dailySales({ days: 98 });
  return { columns: [...columns, { name: 'visits', type: 'int8' }], rows: rows.map(([day, sales], i) => [day!, sales!, String(100 + i)]) };
})();
async function pick(name: string) {
  fireEvent.click(await screen.findByRole('combobox', { name: 'Series' }));
  fireEvent.click(await screen.findByRole('option', { name }));
  await screen.findByRole('table', { name: 'Summary' });
}

test('each series has lines of its own, and looking at another changes nothing', async () => {
  const chosen = show(two, twoData);
  fireEvent.click(await screen.findByRole('switch', { name: 'Trend line' }));
  const first = { series: 0, group: undefined, show: ['trend'] };
  expect(chosen).toHaveBeenLastCalledWith(first);

  await pick('visits');
  expect(chosen).toHaveBeenCalledTimes(1);
  expect(checked('Trend line')).toBe(false);
  expect(screen.getByText('There are also lines on sales.')).toBeTruthy();
  fireEvent.click(screen.getByRole('switch', { name: 'Trend line' }));
  const second = { series: 1, group: undefined, show: ['trend'] };
  expect(chosen).toHaveBeenLastCalledWith({ ...first, others: [second] });

  // Leaving out the last value is for both.
  fireEvent.click(screen.getByRole('switch', { name: /^Leave out the last value/ }));
  expect(chosen).toHaveBeenLastCalledWith({ ...first, leaveOutLast: true, others: [second] });

  // Off again, the first makes way for the second.
  await pick('sales');
  expect(checked('Trend line')).toBe(true);
  fireEvent.click(screen.getByRole('switch', { name: 'Trend line' }));
  expect(chosen).toHaveBeenLastCalledWith({ ...second, leaveOutLast: true });
});

test('a line that is on can have a color and style of its own', async () => {
  const chosen = show(line, dailySales({ days: 98 }));
  await screen.findByRole('table', { name: 'Summary' });
  const button = () => screen.queryByRole('button', { name: 'Color and style of Trend line' });
  expect(button()).toBeNull();
  fireEvent.click(screen.getByRole('switch', { name: 'Trend line' }));
  fireEvent.click(button()!);
  const color = await screen.findByRole('textbox', { name: 'Color' });
  const latest = () => (chosen.mock.lastCall![0] as AnalyzeSettings).styles;

  // What's typed counts once it's a color.
  const calls = chosen.mock.calls.length;
  fireEvent.change(color, { target: { value: '#ff' } });
  expect(chosen).toHaveBeenCalledTimes(calls);
  expect(screen.getByText(/^Use a color such as/)).toBeTruthy();
  fireEvent.change(color, { target: { value: '#ff0000' } });
  expect(latest()).toEqual({ trend: { color: '#ff0000' } });
  fireEvent.click(screen.getByRole('radio', { name: 'Solid' }));
  expect(latest()).toEqual({ trend: { color: '#ff0000', style: 'solid' } });

  // Back at the default, nothing is left of it.
  fireEvent.click(screen.getByRole('radio', { name: 'Dotted' }));
  fireEvent.change(color, { target: { value: '' } });
  expect(latest()).toBeUndefined();
});
