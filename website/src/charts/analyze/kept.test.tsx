import { MantineProvider } from '@mantine/core';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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

const { loadEngine, drawn } = vi.hoisted(() => ({ loadEngine: vi.fn(), drawn: vi.fn() }));
vi.mock('./engine', async (original) => ({ ...(await original<typeof import('./engine')>()), loadEngine }));
// The kinds of ECharts series that the chart would draw.
vi.mock('../EChart', () => ({
  default: ({ option }: { option: { series: { type: string }[] } }) => {
    drawn(option.series.map(({ type }) => type));
    return <div role="img" />;
  },
}));

beforeEach(async () => {
  const { testEngine } = await import('./testEngine');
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
  await waitFor(() => expect(drawn).toHaveBeenLastCalledWith(['line', 'custom', 'line']));
});

test('a chart says why the lines it keeps aren’t there', async () => {
  chart(kept, dailySales({ days: 20 }));
  expect(await screen.findByText(/^Some lines from Analyze aren’t shown\. Needs 28 days to say what’s normal\. This chart has 20\.$/)).toBeTruthy();
  expect(drawn).toHaveBeenLastCalledWith(['line']);
});

test('lines for a group that is gone aren’t drawn for another', async () => {
  const { columns, rows } = data;
  const config: SeriesChartConfig = {
    ...plain,
    series: [{ type: 'line', column: 'sales', splitBy: { column: 'shop' } }],
    analysis: { series: 0, group: 'West', show: ['range'] },
  };
  chart(config, { columns: [...columns, { name: 'shop', type: 'text' }], rows: rows.map((row) => [...row, 'East']) });
  expect(await screen.findByText(/aren’t shown\. The results don’t have this series\.$/)).toBeTruthy();
});

test('a failed download leaves the chart, with a warning', async () => {
  loadEngine.mockRejectedValue(new Error('offline'));
  chart(kept);
  expect(await screen.findByText(/couldn’t be worked out/)).toBeTruthy();
  expect(drawn).toHaveBeenLastCalledWith(['line']);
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
        marked={null}
        onMark={() => {}}
      />
    </MantineProvider>
  );
}

test('keeping saves the choices with the chart, and turning it off takes them out', async () => {
  const onConfig = vi.fn();
  render(<Editor initial={plain} onConfig={onConfig} />);
  const keep = await screen.findByRole('switch', { name: /^Keep on the chart/ });
  fireEvent.click(screen.getByRole('switch', { name: 'Median' }));
  expect(onConfig).not.toHaveBeenCalled();

  fireEvent.click(keep);
  const saved = { ...plain, analysis: { series: 0, show: ['range', 'outside', 'trend', 'median'] } };
  expect(onConfig).toHaveBeenLastCalledWith(saved);
  expect(validateConfig(saved).ok).toBe(true);

  // From then on, choices change the chart.
  fireEvent.click(screen.getByRole('radio', { name: '90%' }));
  expect(onConfig).toHaveBeenLastCalledWith({ ...plain, analysis: { ...saved.analysis, confidence: 90 } });

  fireEvent.click(keep);
  expect(onConfig).toHaveBeenLastCalledWith(plain);
  // What was chosen stays, for now.
  expect((screen.getByRole('switch', { name: 'Median' }) as HTMLInputElement).checked).toBe(true);
  expect((screen.getByRole('radio', { name: '90%' }) as HTMLInputElement).checked).toBe(true);
});

test('someone who can’t change the chart starts from what it keeps, and can’t keep anything', async () => {
  const onConfig = vi.fn();
  render(<Editor initial={kept} canChange={false} onConfig={onConfig} />);
  expect(((await screen.findByRole('switch', { name: 'Values outside it' })) as HTMLInputElement).checked).toBe(false);
  expect(screen.queryByRole('switch', { name: /^Keep on the chart/ })).toBeNull();
  fireEvent.click(screen.getByRole('switch', { name: 'Values outside it' }));
  expect((screen.getByRole('switch', { name: 'Values outside it' }) as HTMLInputElement).checked).toBe(true);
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
});
