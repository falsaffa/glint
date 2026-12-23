import type { ChartConfig } from '../config';
import type { ChartData } from '../resolve';
import { growthData, stepData } from './data';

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

/** Charts that show every kind of coloring, with as many products as there are colors. */
export const colorSamples = (colors: number): { name: string; config: ChartConfig; data: ChartData }[] => {
  const all = salesOf(colors);
  return [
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
};
