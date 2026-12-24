import { dailySales } from '../analyze/dailySales';
import type { ChartData } from '../resolve';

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

/** Made-up monthly orders over a year and a half, with a promotion in March and April 2026. */
export const monthlyOrders: ChartData = {
  columns: [
    { name: 'month', type: 'date' },
    { name: 'orders', type: 'int8' },
  ],
  rows: [
    ['2025-01-01', '1122'],
    ['2025-02-01', '1086'],
    ['2025-03-01', '1190'],
    ['2025-04-01', '1214'],
    ['2025-05-01', '1251'],
    ['2025-06-01', '1203'],
    ['2025-07-01', '1168'],
    ['2025-08-01', '1149'],
    ['2025-09-01', '1262'],
    ['2025-10-01', '1307'],
    ['2025-11-01', '1418'],
    ['2025-12-01', '1475'],
    ['2026-01-01', '1288'],
    ['2026-02-01', '1302'],
    ['2026-03-01', '1694'],
    ['2026-04-01', '1736'],
    ['2026-05-01', '1452'],
    ['2026-06-01', '1431'],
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

/** Made-up orders so far today, for a number on its own. */
export const ordersToday: ChartData = {
  columns: [{ name: 'orders', type: 'int8' }],
  rows: [['386']],
};

/** Made-up revenue this month and last, in one row, for a number compared with another column. */
export const revenueThisMonth: ChartData = {
  columns: [
    { name: 'this_month', type: 'numeric' },
    { name: 'last_month', type: 'numeric' },
  ],
  rows: [['48210.50', '42780.00']],
};

/** Made-up refunds for each month, which went up last month. */
export const monthlyRefunds: ChartData = {
  columns: [
    { name: 'month', type: 'date' },
    { name: 'refunds', type: 'numeric' },
  ],
  rows: [
    ['2026-07-01', '1840.00'],
    ['2026-08-01', '2120.00'],
    ['2026-09-01', '1960.00'],
    ['2026-10-01', '1710.00'],
    ['2026-11-01', '1890.00'],
    ['2026-12-01', '2315.00'],
  ],
};

/** Made-up revenue for each month of a year, with a dip in February. */
export const monthlyRevenue: ChartData = {
  columns: [
    { name: 'month', type: 'date' },
    { name: 'revenue', type: 'numeric' },
  ],
  rows: [
    ['2026-01-01', '41200.00'],
    ['2026-02-01', '38900.00'],
    ['2026-03-01', '43650.00'],
    ['2026-04-01', '45100.00'],
    ['2026-05-01', '44020.00'],
    ['2026-06-01', '47380.00'],
    ['2026-07-01', '46200.00'],
    ['2026-08-01', '49870.00'],
    ['2026-09-01', '51230.00'],
    ['2026-10-01', '50110.00'],
    ['2026-11-01', '53480.00'],
    ['2026-12-01', '57940.00'],
  ],
};

/** Made-up sign-ups each week, with a week that has none recorded. */
export const weeklySignups: ChartData = {
  columns: [
    { name: 'week', type: 'date' },
    { name: 'sign_ups', type: 'int8' },
  ],
  rows: [
    ['2026-11-02', '212'],
    ['2026-11-09', '198'],
    ['2026-11-16', '241'],
    ['2026-11-23', null],
    ['2026-11-30', '263'],
    ['2026-12-07', '250'],
    ['2026-12-14', '287'],
    ['2026-12-21', '274'],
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

const checkoutColumns: ChartData['columns'] = [
  { name: 'variant', type: 'text' },
  { name: 'visited', type: 'int8' },
  { name: 'added_to_cart', type: 'int8' },
  { name: 'started_checkout', type: 'int8' },
  { name: 'paid', type: 'int8' },
];

/** A made-up test of two new checkouts, for the A/B tests. One of them clearly wins. */
export const checkoutTest: ChartData = {
  columns: checkoutColumns,
  rows: [
    ['Control', '6210', '2174', '1118', '652'],
    ['One page', '6184', '2289', '1301', '779'],
    ['Express pay', '6235', '2207', '1170', '694'],
  ],
};

/** The same test on its second day, when it's too soon to tell. */
export const earlyCheckoutTest: ChartData = {
  columns: checkoutColumns,
  rows: [
    ['Control', '1382', '480', '246', '143'],
    ['One page', '1371', '502', '281', '166'],
    ['Express pay', '1390', '497', '262', '151'],
  ],
};

/** A made-up test of a button's color, where the new one's rate is lower. */
export const buttonTest: ChartData = {
  columns: [
    { name: 'button', type: 'text' },
    { name: 'saw_the_page', type: 'int8' },
    { name: 'signed_up', type: 'int8' },
  ],
  rows: [
    ['Blue', '18420', '2210'],
    ['Green', '18377', '1921'],
  ],
};

/** A made-up test of a cheaper supplier, whose rate only has to be about the same. */
export const supplierTest: ChartData = {
  columns: [
    { name: 'supplier', type: 'text' },
    { name: 'orders', type: 'int8' },
    { name: 'kept', type: 'int8' },
  ],
  rows: [
    ['Current', '9120', '8463'],
    ['Cheaper', '9087', '8420'],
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
