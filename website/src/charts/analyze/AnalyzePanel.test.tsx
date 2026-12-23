import { MantineProvider } from '@mantine/core';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

test('shows patterns and a summary, and leaves the values that stand out to the chart', async () => {
  show(line, dailySales({ days: 98, change: (i) => (i >= 91 ? 0.7 : 1) }));
  const summary = await screen.findByRole('table', { name: 'Summary' });
  expect(within(summary).getByText('Average')).toBeTruthy();
  const headings = screen.getAllByRole('heading').map(({ textContent }) => textContent);
  expect(headings).toEqual(['On the chart', expect.stringMatching(/Steady|No clear trend/), 'Patterns', 'Summary', 'What’s counted']);
});

test('a menu chooses how patterns are compared', async () => {
  show(line, dailySales({ days: 98 }));
  const rows = async (name: string) => within(await screen.findByRole('table', { name })).getAllByRole('row').length - 1;
  expect(await rows('Day of the week')).toBe(7);
  for (const [name, parts] of [['Week of the month', 5], ['Month', 4], ['Quarter', 2]] as const) {
    fireEvent.click(screen.getByRole('combobox', { name: 'Compare by' }));
    fireEvent.click(await screen.findByRole('option', { name }));
    expect(await rows(name)).toBe(parts);
  }
  expect(screen.queryByRole('table', { name: 'Day of the week' })).toBeNull();
});

test('how patterns are compared is explained, by keyboard too, for the one that’s chosen', async () => {
  show(line, dailySales({ days: 98 }));
  const info = await screen.findByRole('img', { name: 'How patterns are compared' });
  expect(screen.queryByText(/^Glint takes the average/)).toBeNull();
  fireEvent.focus(info);
  expect(await screen.findByText(/^Glint takes the average for each day of the week,/)).toBeTruthy();
  fireEvent.blur(info);
  fireEvent.click(screen.getByRole('combobox', { name: 'Compare by' }));
  fireEvent.click(await screen.findByRole('option', { name: 'Month' }));
  fireEvent.focus(info);
  expect(await screen.findByText(/^Glint takes the average day in each month,/)).toBeTruthy();
});

test('a way to compare that the chart can’t have says why', async () => {
  const { columns, rows } = dailySales({ days: 364 });
  show(line, { columns, rows: rows.filter((_, i) => i % 7 === 0) });
  expect(await screen.findByRole('table', { name: 'Week of the month' })).toBeTruthy();
  fireEvent.click(screen.getByRole('combobox', { name: 'Compare by' }));
  const missing = await screen.findByRole('option', { name: 'Day of the week (needs daily values)' });
  expect(missing.hasAttribute('data-combobox-disabled')).toBe(true);
});

test('says why when it can’t tell', async () => {
  show(line, dailySales({ days: 19 }));
  expect(await screen.findByRole('heading', { name: 'Can’t tell' })).toBeTruthy();
  expect(screen.getByText('Needs 28 days to say what’s normal. This chart has 19.')).toBeTruthy();
});

test('the confidence changes what stands out, and is explained by keyboard too', async () => {
  show(line, dailySales({ days: 98 }));
  const off = async (level: number) => {
    const text = (await screen.findByText(new RegExp(`^At ${level}%, a day has to be about`))).textContent;
    return Number(/about ([\d.]+)%/.exec(text)![1]);
  };
  const at95 = await off(95);
  fireEvent.click(screen.getByRole('radio', { name: '99%' }));
  expect(await off(99)).toBeGreaterThan(at95);
  fireEvent.click(screen.getByRole('radio', { name: '90%' }));
  expect(await off(90)).toBeLessThan(at95);

  expect(screen.queryByText(/about 1 in 10 ordinary values/)).toBeNull();
  fireEvent.focus(screen.getByRole('img', { name: 'What confidence means' }));
  expect(await screen.findByText(/about 1 in 10 ordinary values/)).toBeTruthy();
});

test('days without a row can count as 0', async () => {
  const { columns, rows } = dailySales({ days: 98 });
  const chosen = show(line, { columns, rows: rows.filter((_, i) => i % 9 !== 2) });
  expect(await screen.findByText(/^11 of 98 days have no row, and are left out\.$/)).toBeTruthy();
  fireEvent.click(screen.getByRole('switch', { name: 'Count days without a row as 0' }));
  expect(await screen.findByText(/^11 of 98 days have no row, and count as 0\.$/)).toBeTruthy();
  expect(chosen).toHaveBeenLastCalledWith(expect.objectContaining({ missingDates: 'zero' }));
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
