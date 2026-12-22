import { MantineProvider } from '@mantine/core';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

import { dialects, formatSql } from './dialects';
import { SqlEditor } from './SqlEditor';

const postgres = dialects.postgres;

test('formats Postgres SQL, keeping comments, casts, and the case of keywords', () => {
  const sql = `-- Paid orders by city
select city, sum(total)::numeric(12,2) as revenue from orders where status = 'paid' and created_at >= $$2026-01-01$$ group by 1`;
  expect(formatSql(sql, postgres)).toBe(`-- Paid orders by city
select
  city,
  sum(total)::numeric(12, 2) as revenue
from
  orders
where
  status = 'paid'
  and created_at >= $$2026-01-01$$
group by
  1`);
});

test('leaves SQL it can’t read alone', () => {
  expect(formatSql("SELECT 'unfinished", postgres)).toBeNull();
});

function renderEditor(value: string) {
  const onChange = vi.fn();
  render(
    <MantineProvider env="test">
      <SqlEditor value={value} tables={[]} dialect={postgres} onChange={onChange} onRun={() => {}} />
    </MantineProvider>,
  );
  // jsdom has no Mac keyboard, so the editor's ⌘ is Ctrl here.
  const pressFormat = () => {
    // Loading the SQL counts as a change, so only those after the keys count.
    onChange.mockClear();
    fireEvent.keyDown(screen.getByLabelText('SQL'), {
      key: 'F',
      code: 'KeyF',
      keyCode: 70,
      ctrlKey: true,
      shiftKey: true,
    });
  };
  return { onChange, pressFormat };
}

test('Ctrl or ⌘ + Shift + F formats the SQL', () => {
  const { onChange, pressFormat } = renderEditor('SELECT a, b FROM t');
  pressFormat();
  expect(onChange).toHaveBeenLastCalledWith('SELECT\n  a,\n  b\nFROM\n  t');
});

test('SQL that can’t be formatted stays as it is', () => {
  const { onChange, pressFormat } = renderEditor("SELECT 'unfinished");
  pressFormat();
  expect(onChange).not.toHaveBeenCalled();
});
