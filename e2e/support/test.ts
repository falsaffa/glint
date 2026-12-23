import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { test as base, expect, type APIRequestContext, type Page } from '@playwright/test';

import { call } from './api.ts';
import { Problems } from './problems.ts';
import { editorSession, sampleConnection, viewerSession } from './settings.ts';

export const barColor = '#c2185b';
export const lineColor = '#00796b';

/** What a chart shows. Its colors are its own, so tests can look for them. */
export const samples = {
  bars: {
    sql: 'SELECT region, sum(amount) AS total FROM orders GROUP BY region ORDER BY region',
    config: {
      version: 1,
      type: 'series',
      x: { column: 'region' },
      series: [{ type: 'bar', column: 'total', color: barColor }],
    },
  },
  line: {
    sql: "SELECT date_trunc('month', ordered_at) AS month, sum(amount) AS total FROM orders GROUP BY 1 ORDER BY 1",
    config: {
      version: 1,
      type: 'series',
      x: { column: 'month' },
      series: [{ type: 'line', column: 'total', color: lineColor, line: { width: 6 } }],
    },
  },
  /** 14 weeks of daily sales from Monday, January 5, 2026, busy on Saturdays. The last week is 40% lower. */
  daily: {
    sql: `SELECT ('2026-01-05'::date + n) AS day,
  round((1000 + CASE WHEN n % 7 = 5 THEN 250 ELSE 0 END) * (1 + 0.08 * sin(n * n)) * CASE WHEN n >= 91 THEN 0.6 ELSE 1 END) AS sales
FROM generate_series(0, 97) AS n
ORDER BY n`,
    config: {
      version: 1,
      type: 'series',
      x: { column: 'day' },
      series: [{ type: 'bar', column: 'sales', color: barColor }],
    },
  },
  table: {
    sql: 'SELECT region, amount FROM orders ORDER BY id',
    config: { version: 1, type: 'table' },
  },
};

type Sample = (typeof samples)[keyof typeof samples];

/**
 * A made-up word, such as "bolemudari", for names that no other test uses. It
 * has no digits, since search never treats a number as misspelled.
 */
export function madeUpWord() {
  const one = (letters: string) => letters[Math.floor(Math.random() * letters.length)]!;
  return Array.from({ length: 5 }, () => one('bdfglmnprstvz') + one('aeiou')).join('');
}

/** Makes what a test needs through the API, in a folder of its own. */
export interface Data {
  /** The sample database's connection. */
  connectionId: string;
  folder: { id: string; name: string };
  /** Makes another folder, inside the test's own. */
  subfolder: (name: string) => Promise<{ id: string; name: string }>;
  chart: (name: string, sample: Sample) => Promise<{ id: string; name: string }>;
  /** Its charts are in two columns, and any text is below them, across the full width. */
  dashboard: (name: string, charts: Record<string, Sample>, texts?: string[]) => Promise<{ id: string; name: string }>;
}

/** Each test starts signed in as the admin, in a browser that has never opened Glint. */
export const test = base.extend<{ problems: Problems; data: Data; editorRequest: APIRequestContext; viewerPage: Page }>({
  // Calls the API as the editor, while the page is the admin's.
  editorRequest: async ({ playwright }, use) => {
    const request = await playwright.request.newContext({ storageState: editorSession });
    await use(request);
    await request.dispose();
  },
  problems: [
    async ({ context }, use) => {
      const problems = new Problems();
      problems.watch(context);
      await use(problems);
      expect(problems.all, 'nothing should go wrong in the browser').toEqual([]);
    },
    { auto: true },
  ],
  // The viewer's own browser, beside the admin's. What goes wrong in it counts too.
  viewerPage: async ({ browser, problems }, use) => {
    const context = await browser.newContext({ storageState: viewerSession });
    problems.watch(context);
    await use(await context.newPage());
    await context.close();
  },
  data: async ({ request }, use) => {
    const { id: connectionId } = JSON.parse(readFileSync(sampleConnection, 'utf8')) as { id: string };
    const { folder } = await call<{ folder: Data['folder'] }>(request, 'FolderService/CreateFolder', {
      name: `Test ${randomUUID().slice(0, 8)}`,
    });
    await use({
      connectionId,
      folder,
      subfolder: async (name) => {
        const { folder: made } = await call<{ folder: Data['folder'] }>(request, 'FolderService/CreateFolder', {
          parentId: folder.id,
          name,
        });
        return made;
      },
      chart: async (name, { sql, config }) => {
        const input = { name, connectionId, sql, config: JSON.stringify(config) };
        const { chart } = await call<{ chart: { id: string } }>(request, 'ChartService/CreateChart', {
          folderId: folder.id,
          input,
        });
        return { id: chart.id, name };
      },
      dashboard: async (name, charts, texts = []) => {
        const below = Math.ceil(Object.keys(charts).length / 2) * 12;
        const input = {
          name,
          charts: Object.entries(charts).map(([title, { sql, config }], i) => ({
            id: randomUUID(),
            title,
            connectionId,
            sql,
            config: JSON.stringify(config),
            place: { column: (i % 2) * 16, row: Math.floor(i / 2) * 12, width: 16, height: 12 },
          })),
          texts: texts.map((markdown, i) => ({
            id: randomUUID(),
            markdown,
            place: { column: 0, row: below + i * 4, width: 32, height: 4 },
          })),
        };
        const { dashboard } = await call<{ dashboard: { id: string } }>(request, 'DashboardService/CreateDashboard', {
          folderId: folder.id,
          input,
        });
        return { id: dashboard.id, name };
      },
    });
  },
});

export { expect };
