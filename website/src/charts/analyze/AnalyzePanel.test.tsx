import { MantineProvider } from '@mantine/core';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, expect, test, vi } from 'vitest';

import { sampleData } from '../../features/playground/samples';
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
          now="2027-01-01T00:00"
          settings={settings}
          onChange={(next) => {
            chosen(next);
            setSettings(next);
          }}
        />
      </MantineProvider>
    );
  }
  render(<Page />);
  return chosen;
}

test('answers first, then shows what is behind it', async () => {
  show(line, dailySales({ days: 98, change: (i) => (i >= 91 ? 0.7 : 1) }));
  expect(await screen.findByRole('heading', { name: 'Different' })).toBeTruthy();
  expect(within(screen.getByRole('status')).getByText(/^Lower than expected\. The last 7 days, June 1 to 7,/)).toBeTruthy();
  expect(within(screen.getByRole('table', { name: 'Summary' })).getByText('Average')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Show each day' }));
  expect(within(screen.getByRole('table', { name: 'Day of the week' })).getAllByRole('row')).toHaveLength(7);
});

test('the confidence changes the answer, and is explained by keyboard too', async () => {
  show(line, dailySales({ days: 98 }));
  const off = async (level: number) => {
    const text = (await screen.findByText(new RegExp(`^At ${level}%, a week has to be about`))).textContent;
    return Number(/about ([\d.]+)%/.exec(text)![1]);
  };
  const at95 = await off(95);
  fireEvent.click(screen.getByRole('radio', { name: '99%' }));
  expect(await off(99)).toBeGreaterThan(at95);
  fireEvent.click(screen.getByRole('radio', { name: '90%' }));
  expect(await off(90)).toBeLessThan(at95);

  expect(screen.queryByText(/about 1 in 10 ordinary days/)).toBeNull();
  fireEvent.focus(screen.getByRole('img', { name: 'What confidence means' }));
  expect(await screen.findByText(/about 1 in 10 ordinary days/)).toBeTruthy();
});

test('lists the days that stand out', async () => {
  show(line, dailySales({ days: 98, change: (i) => (i === 50 ? 0.2 : 1) }));
  expect(await screen.findByText(/^Tuesday, April 21 was far below the expected range/)).toBeTruthy();
  const more = screen.queryByRole('button', { name: /^Show all/ });
  if (more) {
    fireEvent.click(more);
    expect(screen.queryByRole('button', { name: /^Show all/ })).toBeNull();
  }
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
  expect(await screen.findByRole('heading', { name: 'As expected' })).toBeTruthy();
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
  expect(await screen.findByRole('heading', { name: 'As expected' })).toBeTruthy();
});
