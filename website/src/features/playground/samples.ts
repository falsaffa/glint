import { dailySales } from '../../charts/analyze/dailySales';
import type { ChartConfig } from '../../charts/config';
import type { ChartData } from '../../charts/resolve';

/**
 * Made-up sales: 10 weeks in each of 2 quarters. Each week has one row, so
 * simple charts work, and the quarters can be compared week by week.
 */
export const sampleData: ChartData = {
  columns: [
    { name: 'week', type: 'date' },
    { name: 'quarter', type: 'text' },
    { name: 'week_of_quarter', type: 'int4' },
    { name: 'revenue', type: 'numeric' },
    { name: 'new_customers', type: 'int8' },
    { name: 'returning_customers', type: 'int8' },
    { name: 'conversion_rate', type: 'numeric' },
  ],
  rows: [
    ['2026-01-05', 'Q1', '1', '18250.00', '42', '118', '0.0210'],
    ['2026-01-12', 'Q1', '2', '19640.50', '47', '121', '0.0224'],
    ['2026-01-19', 'Q1', '3', '17980.25', '39', '125', '0.0198'],
    ['2026-01-26', 'Q1', '4', '21475.00', '55', '130', '0.0241'],
    ['2026-02-02', 'Q1', '5', '22810.75', '61', '128', '0.0256'],
    ['2026-02-09', 'Q1', '6', '24120.00', '58', '141', null],
    ['2026-02-16', 'Q1', '7', '23355.40', '52', '146', '0.0249'],
    ['2026-02-23', 'Q1', '8', '25890.00', '67', '149', '0.0272'],
    ['2026-03-02', 'Q1', '9', '27140.60', '71', '153', '0.0281'],
    ['2026-03-09', 'Q1', '10', '26475.00', '64', '160', '0.0268'],
    ['2026-04-06', 'Q2', '1', '24980.00', '59', '158', '0.0251'],
    ['2026-04-13', 'Q2', '2', '27615.25', '73', '162', '0.0287'],
    ['2026-04-20', 'Q2', '3', '29340.00', '78', '167', '0.0299'],
    ['2026-04-27', 'Q2', '4', '28105.90', '69', '171', '0.0284'],
    ['2026-05-04', 'Q2', '5', '31260.00', '84', '176', '0.0312'],
    ['2026-05-11', 'Q2', '6', '33475.50', '91', '179', '0.0330'],
    ['2026-05-18', 'Q2', '7', '32190.00', '82', '188', '0.0318'],
    ['2026-05-25', 'Q2', '8', '35820.75', '97', '192', '0.0341'],
    ['2026-06-01', 'Q2', '9', '37405.00', '104', '197', '0.0356'],
    ['2026-06-08', 'Q2', '10', '36950.20', '99', '205', '0.0349'],
  ],
};

/** Made-up daily sales: 14 weeks, with one day far below the others, and a lower last week. */
export const dailyData = dailySales({ days: 98, change: (i) => (i === 40 ? 0.35 : i >= 91 ? 0.75 : 1) });

/** Made-up revenue by sales channel, for the pie. */
export const channelData: ChartData = {
  columns: [
    { name: 'channel', type: 'text' },
    { name: 'revenue', type: 'numeric' },
    { name: 'orders', type: 'int8' },
  ],
  rows: [
    ['Online store', '412500.00', '5120'],
    ['Marketplaces', '228900.50', '3390'],
    ['Wholesale', '187250.00', '410'],
    ['Retail partners', '96400.75', '1205'],
    ['Phone orders', '31800.00', '298'],
  ],
};

/** Made-up growth, some of it negative, for colors around a middle. */
export const growthData: ChartData = {
  columns: [
    { name: 'region', type: 'text' },
    { name: 'quarter', type: 'text' },
    { name: 'change', type: 'numeric' },
  ],
  rows: [
    ['North', 'Q1', '0.082'],
    ['North', 'Q2', '0.124'],
    ['North', 'Q3', '0.031'],
    ['North', 'Q4', '-0.015'],
    ['South', 'Q1', '-0.064'],
    ['South', 'Q2', '-0.021'],
    ['South', 'Q3', '0'],
    ['South', 'Q4', '0.047'],
    ['East', 'Q1', '0.015'],
    ['East', 'Q2', '-0.098'],
    ['East', 'Q3', '-0.112'],
    ['East', 'Q4', '-0.037'],
    ['West', 'Q1', '0.053'],
    ['West', 'Q2', '0.066'],
    ['West', 'Q3', '0.105'],
    ['West', 'Q4', '0.118'],
  ],
};

/** Made-up stores: what each spent on ads, what it sold, and its size. */
export const storeData: ChartData = {
  columns: [
    { name: 'store', type: 'text' },
    { name: 'region', type: 'text' },
    { name: 'ad_spend', type: 'numeric' },
    { name: 'revenue', type: 'numeric' },
    { name: 'customers', type: 'int8' },
  ],
  rows: [
    ['Harbor Street', 'North', '4200', '61200', '1840'],
    ['Maple Square', 'North', '2800', '44100', '1210'],
    ['Old Mill', 'North', '6100', '79800', '2390'],
    ['Riverside', 'North', '1500', '26800', '760'],
    ['Cedar Park', 'South', '3900', '50300', '1620'],
    ['Sunset Mall', 'South', '7400', '91500', '3010'],
    ['Bay View', 'South', '2100', '35600', '980'],
    ['Pine Hill', 'South', '5200', '58700', '1930'],
    ['Station Road', 'West', '3300', '52900', '1450'],
    ['Lakeside', 'West', '4800', '70400', '2120'],
    ['Granite Way', 'West', '900', '18400', '520'],
    ['Westgate', 'West', '6600', '83200', '2680'],
  ],
};

/** Made-up products in a few categories, for the treemaps. */
export const productData: ChartData = {
  columns: [
    { name: 'product', type: 'text' },
    { name: 'category', type: 'text' },
    { name: 'revenue', type: 'numeric' },
  ],
  rows: [
    ['Trail runner', 'Shoes', '18400.00'],
    ['City sneaker', 'Shoes', '15250.00'],
    ['Hiking boot', 'Shoes', '9800.00'],
    ['Sandal', 'Shoes', '4120.00'],
    ['Slipper', 'Shoes', '1650.00'],
    ['Backpack', 'Bags', '12900.00'],
    ['Tote', 'Bags', '7300.00'],
    ['Weekender', 'Bags', '5480.00'],
    ['Pouch', 'Bags', '980.00'],
    ['Rain jacket', 'Outerwear', '11200.00'],
    ['Fleece', 'Outerwear', '6900.00'],
    ['Vest', 'Outerwear', '2750.00'],
    ['Beanie', 'Hats', '3300.00'],
    ['Sun hat', 'Hats', '2100.00'],
    ['Cap', 'Hats', '1890.00'],
    ['Visor', 'Hats', '310.00'],
  ],
};

/** Made-up steps from a visit to an order, for the funnel. */
export const stepData: ChartData = {
  columns: [
    { name: 'step', type: 'text' },
    { name: 'visitors', type: 'int8' },
  ],
  rows: [
    ['Visited the store', '48210'],
    ['Viewed a product', '27930'],
    ['Added to cart', '9845'],
    ['Started checkout', '5120'],
    ['Placed an order', '3388'],
  ],
};

/** Made-up orders: several in each region and category, for the matrix to combine. */
export const orderData: ChartData = {
  columns: [
    { name: 'region', type: 'text' },
    { name: 'category', type: 'text' },
    { name: 'revenue', type: 'numeric' },
  ],
  rows: [
    ['North', 'Shoes', '4210.00'],
    ['North', 'Bags', '2890.50'],
    ['North', 'Shoes', '3105.25'],
    ['North', 'Hats', '640.00'],
    ['South', 'Shoes', '5120.00'],
    ['South', 'Bags', '3980.75'],
    ['South', 'Bags', '1215.00'],
    ['South', 'Hats', '1410.00'],
    ['West', 'Shoes', '2475.00'],
    ['West', 'Hats', '980.40'],
    ['West', 'Hats', '715.00'],
    ['East', 'Bags', '2060.00'],
    ['East', 'Shoes', null],
  ],
};

/** Each example uses the weekly sample data, unless it names its own. */
export const examples: { name: string; config: ChartConfig; data?: ChartData }[] = [
  {
    name: 'Simple bar',
    config: {
      version: 1,
      type: 'series',
      title: { text: 'Weekly revenue' },
      x: { column: 'week' },
      series: [{ type: 'bar', column: 'revenue' }],
    },
  },
  {
    name: 'Simple line',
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
    name: 'Compare two quarters',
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
    name: 'Stacked bars',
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
    name: 'Horizontal bars',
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
    name: 'Bars and a line',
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
    name: 'Daily sales',
    config: {
      version: 1,
      type: 'series',
      title: { text: 'Daily sales', subtitle: 'Made up, to try Analyze on' },
      x: { column: 'day' },
      y: [{ id: 'money', format: { type: 'currency', currency: 'USD' } }],
      series: [{ type: 'line', column: 'sales' }],
    },
    data: dailyData,
  },
  {
    name: 'Daily sales with lines',
    config: {
      version: 1,
      type: 'series',
      title: { text: 'Daily sales', subtitle: 'With lines kept from Analyze' },
      x: { column: 'day' },
      y: [{ id: 'money', format: { type: 'currency', currency: 'USD' } }],
      series: [{ type: 'bar', column: 'sales' }],
      analysis: { series: 0, confidence: 90, show: ['range', 'outside', 'trend', 'average'] },
    },
    data: dailyData,
  },
  {
    name: 'Pie',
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
    name: 'Treemap',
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
    name: 'Treemap with groups',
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
    name: 'Scatter',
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
    name: 'Funnel',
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
    name: 'Matrix',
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
    name: 'Matrix, good and bad',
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
    name: 'Table',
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
