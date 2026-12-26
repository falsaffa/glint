import { MantineProvider } from '@mantine/core';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { dailySales } from '../charts/analyze/dailySales';
import { testEngine } from '../charts/analyze/testEngine';
import type { SeriesChartConfig } from '../charts/config';
import { ChartView } from './ChartView';
import type { HostContext, ToolResult } from './host';

vi.mock('../charts/EChart', () => ({ default: ({ label }: { label: string }) => <div role="img" aria-label={label} /> }));
// As vite.mcp.config.ts arranges for the built page.
vi.mock('../charts/analyze/engine', async (original) => ({
  ...(await original<typeof import('../charts/analyze/engine')>()),
  ...(await import('./engine')),
}));

interface Sent {
  jsonrpc: string;
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
}

/** The AI app around the page. In jsdom, the page is its own parent. */
let sent: Sent[] = [];
const post = vi.spyOn(window, 'postMessage');
beforeEach(() => {
  sent = [];
  post.mockImplementation(((message: Sent) => void sent.push(message)) as typeof window.postMessage);
});
afterEach(() => post.mockReset());

function say(data: object, source: MessageEventSource | null = window) {
  act(() => void window.dispatchEvent(new MessageEvent('message', { data: { jsonrpc: '2.0', ...data }, source })));
}
const last = (method: string) => sent.findLast((message) => message.method === method);

/** Shows the page in an app that can do this much. */
function open(hostCapabilities: object = { openLinks: {}, serverTools: {} }, hostContext: HostContext = {}) {
  const onTheme = vi.fn();
  render(
    <MantineProvider env="test">
      <ChartView onTheme={onTheme} />
    </MantineProvider>,
  );
  say({ id: last('ui/initialize')!.id, result: { protocolVersion: '2026-01-26', hostCapabilities, hostContext } });
  return onTheme;
}
async function opened(...app: Parameters<typeof open>) {
  const onTheme = open(...app);
  await waitFor(() => expect(last('ui/notifications/initialized')).toBeTruthy());
  return onTheme;
}

const url = 'https://glint.example/charts/a';
const chart = {
  name: 'Sales by region',
  config: { version: 1, type: 'pie', slices: { column: 'region' }, value: { column: 'total' } } as object,
  columns: [
    { name: 'region', type: 'text' },
    { name: 'total', type: 'numeric' },
  ],
  rows: [
    ['North', '10.50'],
    ['South', '4'],
  ] as (string | null)[][] | null,
  rowCount: 2,
  truncated: false,
  colors: { light: { palette: ['#c2185b'], positive: '', negative: '' }, dark: null },
  url,
};
const answer = (changes: object = {}): ToolResult => ({
  content: [{ type: 'text', text: JSON.stringify({ name: chart.name, url }) }],
  _meta: { 'glint/chart': { ...chart, ...changes } },
});
const give = (result: ToolResult) => say({ method: 'ui/notifications/tool-result', params: result });

test('draws the chart, follows the app’s theme, and opens Glint through the app', async () => {
  const onTheme = await opened(undefined, { theme: 'dark' });
  expect(last('ui/initialize')!.params).toMatchObject({ protocolVersion: '2026-01-26', appInfo: { name: 'glint-chart' } });
  expect(onTheme).toHaveBeenLastCalledWith('dark');
  expect(screen.getByLabelText('Loading the chart')).toBeTruthy();

  give(answer());
  expect(await screen.findByRole('img', { name: /A pie chart of total by region, with 2 slices/ })).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Sales by region' })).toBeTruthy();
  expect(last('ui/notifications/size-changed')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Open in Glint' }));
  expect(last('ui/open-link')!.params).toEqual({ url });
  // It opened, so there's nothing to copy.
  say({ id: last('ui/open-link')!.id, result: {} });
  await waitFor(() => expect(screen.queryByText(url)).toBeNull());

  say({ method: 'ui/notifications/host-context-changed', params: { theme: 'light' } });
  expect(onTheme).toHaveBeenLastCalledWith('light');
});

test('gives the link to copy if the app won’t open it', async () => {
  await opened({});
  give(answer());
  fireEvent.click(await screen.findByRole('button', { name: 'Open in Glint' }));
  expect(await screen.findByText(url)).toBeTruthy();
  expect(last('ui/open-link')).toBeUndefined();
});

test('fills the screen and comes back, where the app allows it', async () => {
  await opened(undefined, { displayMode: 'inline', availableDisplayModes: ['inline', 'fullscreen'] });
  give(answer());
  fireEvent.click(await screen.findByRole('button', { name: 'Fill the screen' }));
  say({ id: last('ui/request-display-mode')!.id, result: { mode: 'fullscreen' } });
  fireEvent.click(await screen.findByRole('button', { name: 'Back to the conversation' }));
  expect(last('ui/request-display-mode')!.params).toEqual({ mode: 'inline' });
});

test('listens only to the app that shows it', async () => {
  await opened();
  const frame = document.body.appendChild(document.createElement('iframe'));
  say({ method: 'ui/notifications/tool-result', params: answer() }, frame.contentWindow);
  expect(screen.getByLabelText('Loading the chart')).toBeTruthy();
  frame.remove();
  // It answers what it's asked, so the app can take it away.
  say({ id: 7, method: 'ui/resource-teardown', params: {} });
  expect(sent.at(-1)).toEqual({ jsonrpc: '2.0', id: 7, result: {} });
});

describe('a chart it can’t draw says why', () => {
  test.each([
    ['too many rows to send', answer({ rows: null, rowCount: 41_000 }), /This chart has 41,000 rows, which is more than fits/],
    ['no rows', answer({ rows: [], rowCount: 0 }), 'The query returned no rows.'],
    ['a column that isn’t there', answer({ columns: [{ name: 'region', type: 'text' }], rows: [['North']] }), 'This chart can\'t be drawn'],
    ['a config from a newer Glint', answer({ config: { version: 99 } }), /newer release of Glint/],
    ['a query that failed', { isError: true, content: [{ type: 'text', text: '{"error":{"message":"no such table"}}' }] }, 'no such table'],
    ['a refusal', { isError: true, content: [{ type: 'text', text: 'You can’t query this database.' }] }, 'You can’t query this database.'],
  ])('%s', async (_, result, message) => {
    await opened();
    give(result);
    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.queryByRole('img')).toBeNull();
  });
});

test('asks for the chart again when an old conversation comes back without it', async () => {
  await opened(undefined, { toolInfo: { tool: { name: 'show_chart' } } });
  say({ method: 'ui/notifications/tool-input', params: { arguments: { chart_id: 'a' } } });
  give({ content: answer().content });
  expect(last('tools/call')!.params).toEqual({ name: 'show_chart', arguments: { chart_id: 'a' } });
  say({ id: last('tools/call')!.id, result: answer() });
  expect(await screen.findByRole('img', { name: /A pie chart/ })).toBeTruthy();
});

test('without the chart or a way to ask for it, it still has the link', async () => {
  await opened({ openLinks: {} }, { toolInfo: { tool: { name: 'show_chart' } } });
  say({ method: 'ui/notifications/tool-input', params: { arguments: { chart_id: 'a' } } });
  give({ content: answer().content });
  expect(await screen.findByText('This app didn’t pass on the chart’s values.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Open in Glint' })).toBeTruthy();
  expect(last('tools/call')).toBeUndefined();
});

describe('lines kept from Analyze', () => {
  const config: SeriesChartConfig = {
    version: 1,
    type: 'series',
    x: { column: 'day' },
    series: [{ type: 'line', column: 'sales' }],
    analysis: { series: 0, show: ['average'] },
  };
  const data = dailySales({ days: 84 });
  const kept = { config, ...data, rowCount: data.rows.length };

  test('are drawn from the server’s answer', async () => {
    const analysis = testEngine({ config, data, choices: {} });
    await opened();
    give(answer({ ...kept, analysis: [analysis] }));
    expect(await screen.findByRole('img', { name: /It shows the average/ })).toBeTruthy();
  });

  test('are drawn in conversations from before there could be several', async () => {
    await opened();
    give(answer({ ...kept, analysis: testEngine({ config, data, choices: {} }) }));
    expect(await screen.findByRole('img', { name: /It shows the average/ })).toBeTruthy();
  });

  test('are drawn on each series, from its own answer', async () => {
    const two: SeriesChartConfig = {
      ...config,
      series: [...config.series, { type: 'line', column: 'sales', name: 'again' }],
      analysis: { series: 0, show: ['average'], others: [{ series: 1, show: ['trend'] }] },
    };
    await opened();
    give(answer({ ...kept, config: two, analysis: [0, 1].map((series) => testEngine({ config: two, data, choices: { series } })) }));
    expect(await screen.findByRole('img', { name: /It shows the average of sales, and the trend line of again\.$/ })).toBeTruthy();
  });

  test('are left out without a warning if it didn’t come', async () => {
    await opened();
    give(answer(kept));
    expect(await screen.findByRole('img', { name: /with values over time\.$/ })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
