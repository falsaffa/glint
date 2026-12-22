import { Card, MantineProvider, mergeThemeOverrides, SimpleGrid, Table } from '@mantine/core';
import { useId, useMemo } from 'react';

import { Chart } from '../../charts/Chart';
import { ChartColorsProvider } from '../../charts/ChartColorsProvider';
import type { ChartConfig } from '../../charts/config';
import type { ChartData } from '../../charts/resolve';
import type { ChartColors, Mode } from '../../charts/theme';
import { cssVariablesResolver, theme } from '../../design/theme';
import { growthData, stepData } from '../playground/samples';

const products = ['Coffee', 'Tea', 'Juice', 'Soda', 'Water', 'Snacks', 'Cakes', 'Gifts'];
const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'];

/** Made-up sales of as many products as there are colors, so every color shows. */
const salesOf = (count: number): ChartData => ({
  columns: [
    { name: 'month', type: 'text' },
    { name: 'product', type: 'text' },
    { name: 'sales', type: 'int4' },
  ],
  rows: months.flatMap((month, m) =>
    Array.from({ length: count }, (_, p) => [
      month,
      products[p] ?? `Product ${p + 1}`,
      String(52 - (p % 8) * 4 + m * (p % 3) * 3 + ((m * 7 + p * 5) % 11)),
    ]),
  ),
});

const sales = salesOf(6);

const chartsFor = (all: ChartData): { name: string; config: ChartConfig; data: ChartData }[] => [
  {
    name: 'bars',
    data: all,
    config: {
      version: 1,
      type: 'series',
      title: { text: 'Bars' },
      x: { column: 'month' },
      series: [{ type: 'bar', column: 'sales', stack: 'all', splitBy: { column: 'product' } }],
      legend: { show: false },
    },
  },
  {
    name: 'lines',
    data: all,
    config: {
      version: 1,
      type: 'series',
      title: { text: 'Lines' },
      x: { column: 'month' },
      series: [{ type: 'line', column: 'sales', splitBy: { column: 'product' } }],
      legend: { show: false },
    },
  },
  {
    name: 'pie',
    data: { ...all, rows: all.rows.filter(([month]) => month === 'Jun') },
    config: {
      version: 1,
      type: 'pie',
      title: { text: 'Pie' },
      slices: { column: 'product' },
      value: { column: 'sales' },
      legend: { show: false },
    },
  },
  {
    name: 'matrix',
    data: sales,
    config: {
      version: 1,
      type: 'matrix',
      title: { text: 'Matrix' },
      rows: { column: 'product' },
      columns: { column: 'month' },
      value: { column: 'sales' },
    },
  },
  {
    name: 'good and bad',
    data: growthData,
    config: {
      version: 1,
      type: 'matrix',
      title: { text: 'Positive and negative' },
      rows: { column: 'region' },
      columns: { column: 'quarter' },
      value: { column: 'change', format: { type: 'percent', decimals: 1 } },
      shading: { scale: 'positive-negative' },
    },
  },
  {
    name: 'funnel',
    data: stepData,
    config: {
      version: 1,
      type: 'funnel',
      title: { text: 'Funnel' },
      stages: { column: 'step' },
      value: { column: 'visitors' },
    },
  },
];

/*
 * Mantine draws these by the page's mode, even inside a preview in the other
 * one. Its CSS variables do follow the preview, so they're given here.
 */
const border = 'var(--mantine-color-default-border)';
const previewTheme = mergeThemeOverrides(theme, {
  components: {
    Card: Card.extend({
      styles: { root: { background: 'var(--mantine-color-body)', color: 'var(--mantine-color-text)', borderColor: border } },
    }),
    Table: Table.extend({ defaultProps: { borderColor: border } }),
  },
});

/** Every kind of coloring on made-up data, in light or dark mode, whichever the page itself is in. */
export function ColorPreview({ colors, mode }: { colors: ChartColors; mode: Mode }) {
  const count = colors.light.palette.length;
  const charts = useMemo(() => chartsFor(salesOf(count)), [count]);
  const id = `preview-${useId().replace(/\W/g, '')}`;
  return (
    <div id={id} data-testid="preview" data-mantine-color-scheme={mode}>
      {/* Its own provider, so that the text and lines around the charts change mode too. */}
      <MantineProvider
        theme={previewTheme}
        cssVariablesResolver={cssVariablesResolver}
        cssVariablesSelector={`#${id}`}
        getRootElement={() => document.getElementById(id) ?? undefined}
        forceColorScheme={mode}
      >
        <ChartColorsProvider colors={colors}>
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            {charts.map(({ name, config, data }) => (
              <Card key={name} withBorder padding="sm">
                <Chart config={config} data={data} height={260} />
              </Card>
            ))}
          </SimpleGrid>
        </ChartColorsProvider>
      </MantineProvider>
    </div>
  );
}
