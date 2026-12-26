import { MantineProvider } from '@mantine/core';
import { render, screen, within } from '@testing-library/react';
import { expect, test } from 'vitest';

import type { Block } from './documentSlice';
import { DocumentTable } from './DocumentTable';

type TableBlock = Extract<Block, { kind: 'table' }>;

const block = (headerRow: boolean, headerColumn: boolean): TableBlock => ({
  kind: 'table',
  id: 't',
  headerRow,
  headerColumn,
  rows: [
    [
      { markdown: 'City', align: '' },
      { markdown: 'Sales', align: 'right' },
    ],
    [
      { markdown: 'York', align: '' },
      { markdown: '**12**', align: 'right' },
    ],
    [
      { markdown: 'Leeds', align: 'center' },
      { markdown: '9', align: 'right' },
    ],
  ],
});

function shown(b: TableBlock) {
  render(
    <MantineProvider env="test">
      <DocumentTable block={b} />
    </MantineProvider>,
  );
  return screen.getByRole('table');
}

/** Once each cell's Markdown, which loads on its own, has been read. */
const read = (table: HTMLElement) => within(table).findByText('Leeds');

test('a header row names the columns, and a header column the rows', async () => {
  const table = shown(block(true, true));
  expect(table.classList).toContain('glint-table');
  await read(table);
  expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['City', 'Sales']);
  expect(within(table).getAllByRole('rowheader').map((h) => h.textContent)).toEqual(['York', 'Leeds']);
  expect(within(table).getAllByRole('cell').map((c) => c.textContent)).toEqual(['12', '9']);
  // A cell's Markdown is read.
  expect(within(table).getByText('12').tagName).toBe('STRONG');
});

test('without headers, every cell is plain, and each lines up as it was written', async () => {
  const table = shown(block(false, false));
  await read(table);
  const cells = within(table).getAllByRole('cell');
  expect(cells).toHaveLength(6);
  expect(within(table).queryAllByRole('columnheader')).toHaveLength(0);
  expect(within(table).queryAllByRole('rowheader')).toHaveLength(0);
  expect(cells.map((c) => c.style.textAlign)).toEqual(['', 'right', '', 'right', 'center', 'right']);
});

test('a header row alone leaves the first column plain', async () => {
  const table = shown(block(true, false));
  expect(await within(table).findAllByRole('columnheader')).toHaveLength(2);
  expect(within(table).queryAllByRole('rowheader')).toHaveLength(0);
});
