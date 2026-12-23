import type { ChartConfig } from '../config';
import type { ChartData } from '../resolve';
import { channelData, dailyData, growthData, orderData, productData, sampleData, stepData, storeData } from './data';
import { deliveryCounts, orderRows, sizeCounts } from './orders';

export interface Example {
  /** Its address in the gallery, `/playground/charts/<id>`. */
  id: string;
  name: string;
  /** What it's good for, in a line. */
  about: string;
  config: ChartConfig;
  data: ChartData;
}

/**
 * Every example of a chart, with made-up data that looks like a real business.
 * The gallery at `/playground/charts` shows them all, and the chart tests and
 * screenshots use them too. Each type of chart needs at least one.
 */
export const examples: Example[] = [
  {
    id: 'simple-bar',
    name: 'Simple bar',
    about: 'One value for each week or category.',
    data: sampleData,
    config: {
      version: 1,
      type: 'series',
      title: { text: 'Weekly revenue' },
      x: { column: 'week' },
      series: [{ type: 'bar', column: 'revenue' }],
    },
  },
  {
    id: 'simple-line',
    name: 'Simple line',
    about: 'How a value changes over time. Missing values leave a gap.',
    data: sampleData,
    config: {
      version: 1,
      type: 'series',
      title: { text: 'Conversion rate', subtitle: 'The gap in February is a missing value' },
      x: { column: 'week' },
      y: [{ id: 'rate', format: { type: 'percent', decimals: 1 } }],
      series: [{ type: 'line', column: 'conversion_rate', line: { curve: 'smooth', points: true } }],
    },
  },
  {
    id: 'compare-two-quarters',
    name: 'Compare two quarters',
    about: 'The same weeks, side by side.',
    data: sampleData,
    config: {
      version: 1,
      type: 'series',
      title: { text: 'Revenue by week of the quarter' },
      x: { column: 'week_of_quarter', label: 'Week of the quarter' },
      y: [{ id: 'money', format: { type: 'currency', currency: 'USD' } }],
      series: [
        {
          type: 'bar',
          column: 'revenue',
          splitBy: { column: 'quarter', names: { Q1: 'First quarter', Q2: 'Second quarter' } },
        },
      ],
    },
  },
  {
    id: 'stacked-bars',
    name: 'Stacked bars',
    about: 'Parts that add up to a total.',
    data: sampleData,
    config: {
      version: 1,
      type: 'series',
      title: { text: 'Customers', subtitle: 'New and returning, by week' },
      x: { column: 'week', format: { type: 'date', pattern: 'MMM D' } },
      series: [
        { type: 'bar', column: 'returning_customers', name: 'Returning', stack: 'customers' },
        { type: 'bar', column: 'new_customers', name: 'New', stack: 'customers' },
      ],
      legend: { position: 'bottom' },
    },
  },
  {
    id: 'horizontal-bars',
    name: 'Horizontal bars',
    about: 'Long names, or a target to compare with.',
    data: sampleData,
    config: {
      version: 1,
      type: 'series',
      title: { text: 'Weekly revenue against a target' },
      orientation: 'horizontal',
      x: { column: 'week', sort: 'descending', format: { type: 'date', pattern: 'MMM D' } },
      y: [{ id: 'money', format: { type: 'currency', currency: 'USD', decimals: 0 } }],
      series: [{ type: 'bar', column: 'revenue', color: '#00a888' }],
      referenceLines: [{ value: 30000, label: 'Target' }],
    },
  },
  {
    id: 'bars-and-a-line',
    name: 'Bars and a line',
    about: 'Two measures with different units, on two axes.',
    data: sampleData,
    config: {
      version: 1,
      type: 'series',
      title: { text: 'Revenue and conversion rate' },
      x: { column: 'week', format: { type: 'date', pattern: 'MMM D' } },
      y: [
        { id: 'money', label: 'Revenue', format: { type: 'currency', currency: 'USD', decimals: 0 } },
        { id: 'rate', label: 'Conversion rate', position: 'right', min: 0, format: { type: 'percent', decimals: 1 } },
      ],
      series: [
        { type: 'bar', column: 'revenue', name: 'Revenue', axis: 'money' },
        {
          type: 'line',
          column: 'conversion_rate',
          name: 'Conversion rate',
          axis: 'rate',
          missing: 'connect',
          line: { width: 3 },
        },
      ],
      zoom: true,
    },
  },
  {
    id: 'daily-sales',
    name: 'Daily sales',
    about: 'Daily values with a low last week, to try Analyze on.',
    data: dailyData,
    config: {
      version: 1,
      type: 'series',
      title: { text: 'Daily sales', subtitle: 'Made up, to try Analyze on' },
      x: { column: 'day' },
      y: [{ id: 'money', format: { type: 'currency', currency: 'USD' } }],
      series: [{ type: 'line', column: 'sales' }],
    },
  },
  {
    id: 'daily-sales-with-lines',
    name: 'Daily sales with lines',
    about: 'The expected range, trend, and average, kept from Analyze.',
    data: dailyData,
    config: {
      version: 1,
      type: 'series',
      title: { text: 'Daily sales', subtitle: 'With lines kept from Analyze' },
      x: { column: 'day' },
      y: [{ id: 'money', format: { type: 'currency', currency: 'USD' } }],
      series: [{ type: 'bar', column: 'sales' }],
      analysis: { series: 0, confidence: 90, show: ['range', 'outside', 'trend', 'average'] },
    },
  },
  {
    id: 'pie',
    name: 'Pie',
    about: 'A few parts of one whole.',
    data: channelData,
    config: {
      version: 1,
      type: 'pie',
      title: { text: 'Revenue by channel' },
      slices: { column: 'channel' },
      value: { column: 'revenue', format: { type: 'currency', currency: 'USD', decimals: 0 } },
      sort: 'descending',
      donut: true,
    },
  },
  {
    id: 'treemap',
    name: 'Treemap',
    about: 'Many parts of one whole, where a pie would have too many slices.',
    data: productData,
    config: {
      version: 1,
      type: 'treemap',
      title: { text: 'Revenue by product' },
      tiles: { column: 'product' },
      value: { column: 'revenue', format: { type: 'currency', currency: 'USD', decimals: 0 } },
    },
  },
  {
    id: 'treemap-with-groups',
    name: 'Treemap with groups',
    about: 'Parts of a whole, and the groups they belong to.',
    data: productData,
    config: {
      version: 1,
      type: 'treemap',
      title: { text: 'Revenue by product and category' },
      tiles: { column: 'product' },
      value: { column: 'revenue', format: { type: 'currency', currency: 'USD', decimals: 0 } },
      groupBy: { column: 'category' },
      labels: { content: 'name-percent' },
    },
  },
  {
    id: 'scatter',
    name: 'Scatter',
    about: 'Whether two numbers go together, with a third as each point’s size.',
    data: storeData,
    config: {
      version: 1,
      type: 'scatter',
      title: { text: 'Ad spend and revenue by store' },
      x: { column: 'ad_spend', label: 'Ad spend', format: { type: 'currency', currency: 'USD', decimals: 0 } },
      y: { column: 'revenue', label: 'Revenue', format: { type: 'currency', currency: 'USD', decimals: 0 } },
      size: { column: 'customers', label: 'Customers' },
      colorBy: { column: 'region' },
      pointName: 'store',
    },
  },
  {
    id: 'distribution',
    name: 'Distribution',
    about: 'What most orders come to, with the few largest gathered at the end.',
    data: orderRows,
    config: {
      version: 1,
      type: 'distribution',
      title: { text: 'Order totals' },
      values: { column: 'total', format: { type: 'currency', currency: 'USD' } },
    },
  },
  {
    id: 'distribution-with-lines',
    name: 'Distribution with lines',
    about: 'The same orders, with the median and some percentiles turned on.',
    data: orderRows,
    config: {
      version: 1,
      type: 'distribution',
      title: { text: 'Order totals' },
      values: { column: 'total', format: { type: 'currency', currency: 'USD' } },
      markers: { median: true, percentiles: [25, 75, 90] },
    },
  },
  {
    id: 'distribution-of-whole-numbers',
    name: 'Distribution of whole numbers',
    about: 'A bar for each number, since there are only a few.',
    data: orderRows,
    config: {
      version: 1,
      type: 'distribution',
      title: { text: 'Items per order' },
      values: { column: 'items', label: 'Items' },
      markers: { average: true },
    },
  },
  {
    id: 'distribution-below-zero',
    name: 'Distribution below zero',
    about: 'Profits and losses, in bins of a chosen width.',
    data: orderRows,
    config: {
      version: 1,
      type: 'distribution',
      title: { text: 'Profit per order' },
      values: { column: 'profit', format: { type: 'currency', currency: 'USD', decimals: 0 } },
      bins: { by: 'width', width: 5 },
      markers: { median: true },
      color: 'positive',
    },
  },
  {
    id: 'distribution-of-counts',
    name: 'Distribution of counts',
    about: 'Values the query has already counted, with an empty place where there are none.',
    data: deliveryCounts,
    config: {
      version: 1,
      type: 'distribution',
      title: { text: 'Days to deliver' },
      values: { column: 'days', label: 'Days' },
      counts: { column: 'count' },
      markers: { percentiles: [90] },
      measure: 'count',
    },
  },
  {
    id: 'distribution-of-text',
    name: 'Distribution of text',
    about: 'What share of the total is in each category.',
    data: sizeCounts,
    config: {
      version: 1,
      type: 'distribution',
      title: { text: 'Orders by size' },
      values: { column: 'size' },
      counts: { column: 'orders' },
      labels: { show: true },
    },
  },
  {
    id: 'funnel',
    name: 'Funnel',
    about: 'Where people drop out along the way.',
    data: stepData,
    config: {
      version: 1,
      type: 'funnel',
      title: { text: 'From visit to order', subtitle: 'Last 30 days' },
      stages: { column: 'step' },
      value: { column: 'visitors' },
      labels: { percent: 'previous' },
    },
  },
  {
    id: 'matrix',
    name: 'Matrix',
    about: 'Two columns crossed, with totals. Darker means more.',
    data: orderData,
    config: {
      version: 1,
      type: 'matrix',
      title: { text: 'Revenue by region and category' },
      rows: { column: 'region', label: 'Region', sort: 'total' },
      columns: { column: 'category', label: 'Category' },
      value: { column: 'revenue', label: 'revenue', format: { type: 'currency', currency: 'USD', decimals: 0 } },
      summary: 'sum',
      totals: true,
    },
  },
  {
    id: 'matrix-good-and-bad',
    name: 'Matrix, good and bad',
    about: 'Changes above and below zero, in two colors.',
    data: growthData,
    config: {
      version: 1,
      type: 'matrix',
      title: { text: 'Change in revenue since last year' },
      rows: { column: 'region', label: 'Region' },
      columns: { column: 'quarter', label: 'Quarter' },
      value: { column: 'change', label: 'Change', format: { type: 'percent', decimals: 1 } },
      shading: { scale: 'positive-negative' },
    },
  },
  {
    id: 'table',
    name: 'Table',
    about: 'The rows themselves, with colors where they matter.',
    data: sampleData,
    config: {
      version: 1,
      type: 'table',
      title: { text: 'Weekly sales' },
      columns: [
        { column: 'week', heading: 'Week', format: { type: 'date', pattern: 'MMM D, YYYY' } },
        { column: 'quarter', heading: 'Quarter' },
        {
          column: 'revenue',
          heading: 'Revenue',
          format: { type: 'currency', currency: 'USD', decimals: 0 },
          shade: {},
        },
        { column: 'new_customers', heading: 'New customers' },
        { column: 'conversion_rate', heading: 'Conversion', format: { type: 'percent', decimals: 1 } },
      ],
      colorRules: [
        { column: 'conversion_rate', test: 'less-than', number: 0.022, background: '#ffe3e3' },
        { column: 'new_customers', test: 'at-least', number: 90, background: '#d3f9d8', scope: 'row' },
      ],
      rowsPerPage: 25,
    },
  },
];
