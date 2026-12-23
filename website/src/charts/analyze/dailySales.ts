import type { ChartData } from '../resolve';

const day = 24 * 60 * 60 * 1000;
/** Monday to Sunday, in percent. */
const week = [96, 94, 95, 99, 108, 122, 86];

interface Options {
  days: number;
  /** A Monday, such as "2026-03-02". */
  from?: string;
  /** What each day is multiplied by, counted from the first. */
  change?: (day: number) => number;
}

/**
 * Made-up daily sales, always the same: busy Saturdays, quiet Sundays, and
 * around 6,000 a day, give or take a tenth.
 */
export function dailySales({ days, from = '2026-03-02', change = () => 1 }: Options): ChartData {
  let seed = 20_261;
  const chance = () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;
  const start = Date.parse(`${from}T00:00:00Z`);
  const rows = Array.from({ length: days }, (_, i) => {
    // Adding a few even chances up makes a bell curve.
    const surprise = (chance() + chance() + chance() + chance() - 2) * 0.17;
    const sales = 60 * week[i % 7]! * (1 + surprise) * change(i);
    return [new Date(start + i * day).toISOString().slice(0, 10), sales.toFixed(2)];
  });
  return { columns: [{ name: 'day', type: 'date' }, { name: 'sales', type: 'numeric' }], rows };
}
