import { MantineProvider } from '@mantine/core';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, expect, test, vi } from 'vitest';

import { Chart } from '../Chart';
import type { ChartConfig, SeriesChartConfig } from '../config';
import type { ChartData } from '../resolve';
import { validateConfig } from '../validate';
import type { AnalyzeSettings } from './analysis';
import { AnalyzePanel } from './AnalyzePanel';
import { dailySales } from './dailySales';
import { analyzeControls } from './kept';
import { testEngine } from './testEngine';

const { loadEngine, drawn } = vi.hoisted(() => ({ loadEngine: vi.fn(), drawn: vi.fn() }));
vi.mock('./engine', async (original) => ({ ...(await original<typeof import('./engine')>()), loadEngine }));
// The kinds of ECharts series that the chart would draw.
vi.mock('../EChart', () => ({
  default: ({ option }: { option: { series: { type: string }[] } }) => {
    drawn(option.series.map(({ type }) => type));
    return <div role="img" />;
  },
}));

beforeEach(() => {
  loadEngine.mockReset().mockResolvedValue(testEngine);
  drawn.mockReset();
});

const data = dailySales({ days: 98 });
const plain: SeriesChartConfig = {
  version: 1,
  type: 'series',
  x: { column: 'day' },
  series: [{ type: 'line', column: 'sales' }],
};
const kept: SeriesChartConfig = { ...plain, analysis: { series: 0, show: ['range', 'trend'] } };

const chart = (config: ChartConfig, rows: ChartData = data) =>
  render(
    <MantineProvider env="test">
      <Chart config={config} data={rows} />
    </MantineProvider>,
  );

test('a chart draws the lines it keeps, and one without any loads nothing', async () => {
  chart(plain);
  await waitFor(() => expect(drawn).toHaveBeenLastCalledWith(['line']));
  expect(loadEngine).not.toHaveBeenCalled();
  chart(kept);
  await waitFor(() => expect(drawn).toHaveBeenLastCalledWith(['line', 'custom', 'line', 'custom']));
});

test('a chart draws lines on several series, each with an answer of its own', async () => {
  const config: SeriesChartConfig = {
    ...plain,
    series: [...plain.series, { type: 'line', column: 'sales', name: 'again' }],
    analysis: { series: 0, show: ['trend'], others: [{ series: 1, show: ['trend'] }] },
  };
  expect(validateConfig(config).ok).toBe(true);
  chart(config);
  await waitFor(() => expect(drawn).toHaveBeenLastCalledWith(['line', 'line', 'line', 'custom', 'line', 'custom']));
});

// The Analyze tab says why. On the chart, a warning would only take its room, as on a dashboard.
test('a chart that can’t draw some of the lines it keeps draws the rest, without a warning', async () => {
  chart(kept, dailySales({ days: 2 }));
  // Two values have a trend line, with its label, but no range.
  await waitFor(() => expect(drawn).toHaveBeenLastCalledWith(['line', 'line', 'custom']));
  expect(screen.queryByRole('alert')).toBeNull();
});

test('lines for a group that is gone aren’t drawn for another', async () => {
  const { columns, rows } = data;
  const config: SeriesChartConfig = {
    ...plain,
    series: [{ type: 'line', column: 'sales', splitBy: { column: 'shop' } }],
    analysis: { series: 0, group: 'West', show: ['range'] },
  };
  const run = vi.fn(testEngine);
  loadEngine.mockResolvedValue(run);
  chart(config, { columns: [...columns, { name: 'shop', type: 'text' }], rows: rows.map((row) => [...row, 'East']) });
  await waitFor(() => expect(run).toHaveReturnedWith(expect.objectContaining({ problem: 'series' })));
  expect(drawn).toHaveBeenLastCalledWith(['line']);
  expect(screen.queryByRole('alert')).toBeNull();
});

test('a failed download leaves the chart as it is, without a warning', async () => {
  const failed = Promise.reject(new Error('offline'));
  loadEngine.mockReturnValue(failed);
  chart(kept);
  await waitFor(() => expect(loadEngine).toHaveBeenCalled());
  await act(() => failed.catch(() => {}));
  expect(drawn).toHaveBeenLastCalledWith(['line']);
  expect(screen.queryByRole('alert')).toBeNull();
});

function Editor({ initial, canChange = true, onConfig }: { initial: SeriesChartConfig; canChange?: boolean; onConfig: (config: ChartConfig) => void }) {
  const [config, setConfig] = useState<ChartConfig>(initial);
  const [chosen, setChosen] = useState<AnalyzeSettings | null>(null);
  const change = (next: ChartConfig) => {
    onConfig(next);
    setConfig(next);
  };
  return (
    <MantineProvider env="test">
      <AnalyzePanel
        config={config}
        data={data}
        {...analyzeControls(config, chosen, setChosen, canChange ? change : null)}
      />
    </MantineProvider>
  );
}

test('keeping saves the choices with the chart, and turning it off takes them out', async () => {
  const onConfig = vi.fn();
  render(<Editor initial={plain} onConfig={onConfig} />);
  const keep = await screen.findByRole('switch', { name: /^Keep on the chart/ });
  // There's nothing to keep yet.
  expect((keep as HTMLInputElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('switch', { name: 'Median' }));
  expect(onConfig).not.toHaveBeenCalled();

  fireEvent.click(keep);
  const saved = { ...plain, analysis: { series: 0, show: ['median'] } };
  expect(onConfig).toHaveBeenLastCalledWith(saved);
  expect(validateConfig(saved).ok).toBe(true);

  // From then on, choices change the chart.
  fireEvent.click(screen.getByRole('radio', { name: '90%' }));
  expect(onConfig).toHaveBeenLastCalledWith({ ...plain, analysis: { ...saved.analysis, confidence: 90 } });
  fireEvent.click(screen.getByRole('switch', { name: /^Leave out the last value/ }));
  const percentiles = screen.getByRole('combobox', { name: 'Percentiles' });
  act(() => percentiles.focus());
  fireEvent.change(percentiles, { target: { value: '25' } });
  fireEvent.keyDown(percentiles, { key: 'Enter' });
  const whole = { ...plain, analysis: { ...saved.analysis, confidence: 90, percentiles: [25], leaveOutLast: true } };
  expect(onConfig).toHaveBeenLastCalledWith(whole);
  expect(validateConfig(whole).ok).toBe(true);

  fireEvent.click(keep);
  expect(onConfig).toHaveBeenLastCalledWith(plain);
  // What was chosen stays, for now.
  expect((screen.getByRole('switch', { name: 'Median' }) as HTMLInputElement).checked).toBe(true);
  expect((screen.getByRole('radio', { name: '90%' }) as HTMLInputElement).checked).toBe(true);
});

test('someone who can’t change the chart starts from what it keeps, and can’t keep anything', async () => {
  const onConfig = vi.fn();
  render(<Editor initial={kept} canChange={false} onConfig={onConfig} />);
  expect(((await screen.findByRole('switch', { name: 'Circle values outside it' })) as HTMLInputElement).checked).toBe(false);
  expect(screen.queryByRole('switch', { name: /^Keep on the chart/ })).toBeNull();
  fireEvent.click(screen.getByRole('switch', { name: 'Circle values outside it' }));
  expect((screen.getByRole('switch', { name: 'Circle values outside it' }) as HTMLInputElement).checked).toBe(true);
  expect(onConfig).not.toHaveBeenCalled();
});

test('the config names a series that is there, and a group only if it’s split', () => {
  const problems = (analysis: object) => {
    const checked = validateConfig({ ...plain, analysis });
    return checked.ok ? [] : checked.problems.map(({ path }) => path.join('.'));
  };
  expect(problems({ series: 0, show: [] })).toEqual([]);
  expect(problems({ series: 1, show: [] })).toEqual(['analysis.series']);
  expect(problems({ series: 0, group: 'East', show: [] })).toEqual(['analysis.group']);
  expect(problems({ series: 0, confidence: 80, show: [] })).toEqual(['analysis.confidence']);
  expect(problems({ series: 0, percentiles: [25, 25], show: [] })).toEqual(['analysis.percentiles.1']);
  const others = (...lines: object[]) => problems({ series: 0, show: [], others: lines });
  expect(others({ series: 1, show: [] })).toEqual(['analysis.others.0.series']);
  expect(others({ series: 0, show: ['trend'] })).toEqual(['analysis.others.0.series']);
  expect(problems({ series: 0, show: ['trend'], styles: { trend: { color: 'red', style: 'solid' } } })).toEqual([]);
  expect(problems({ series: 0, show: ['trend'], styles: { trend: { color: '#12' } } })).toEqual(['analysis.styles.trend.color']);
  // It no longer does anything, but charts from before may have it.
  expect(problems({ series: 0, missingDates: 'zero', show: ['range'] })).toEqual([]);
});
