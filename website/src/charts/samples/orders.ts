import type { ChartData } from '../resolve';

/*
 * Made-up orders from one shop, for distributions. They look random, but every
 * run makes the same ones, so charts of them never change.
 */

let state = 42;
/** The next number from 0 to 1, always in the same order. */
function random(): number {
  state = (state * 1664525 + 1013904223) % 4294967296;
  return state / 4294967296;
}

/** A number from a bell curve around 0. */
const bell = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());

const rows = Array.from({ length: 2000 }, (_, i) => {
  // Most orders are small, and a few are very large.
  const total = Math.exp(3.9 + 0.7 * bell());
  const items = 1 + Math.floor(-Math.log(1 - random()) * (1 + total / 60));
  // Margins vary, and some orders lose money on shipping and discounts.
  const profit = total * (0.24 + 0.1 * bell()) - 6 - 3 * random();
  return [String(10001 + i), total.toFixed(2), String(Math.min(items, 12)), profit.toFixed(2)];
});

/** One row for each of 2,000 orders. */
export const orderRows: ChartData = {
  columns: [
    { name: 'order_id', type: 'int8' },
    { name: 'total', type: 'numeric' },
    { name: 'items', type: 'int4' },
    { name: 'profit', type: 'numeric' },
  ],
  rows,
};

/** How many orders took each number of days to arrive, already counted by the query. */
export const deliveryCounts: ChartData = {
  columns: [
    { name: 'days', type: 'int4' },
    { name: 'count', type: 'int8' },
  ],
  rows: [
    ['1', '96'],
    ['2', '428'],
    ['3', '655'],
    ['4', '398'],
    ['5', '204'],
    ['6', '88'],
    ['7', '71'],
    ['8', '34'],
    ['9', '17'],
    ['11', '6'],
    ['14', '3'],
  ],
};

/** How many orders were of each size, by name. */
export const sizeCounts: ChartData = {
  columns: [
    { name: 'size', type: 'text' },
    { name: 'orders', type: 'int8' },
  ],
  rows: [
    ['Small', '498'],
    ['Medium', '1011'],
    ['Large', '412'],
    ['Extra large', '79'],
  ],
};
