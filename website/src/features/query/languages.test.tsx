import { MantineProvider } from '@mantine/core';
import { render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { expect, test } from 'vitest';

import { createStore } from '../../store';
import { FilterButton } from '../filters/FilterBar';
import { formatQuery, LanguageContext, languageOf, languages, type Language } from './languages';

test('each kind of connection has its language, and a chart without a connection is SQL', () => {
  expect(languageOf({ kind: 'postgres', database: 'shop' })).toBe(languages.postgres);
  expect(languageOf({ kind: 'bigquery', database: '' })).toBe(languages.bigquery);
  // A ClickHouse query names the connection's own database's tables on their own.
  expect(languageOf({ kind: 'clickhouse', database: 'shop' })).toEqual({ ...languages.clickhouse, defaultSchema: 'shop' });
  expect(languageOf({ kind: 'mongodb', database: 'shop' })).toBe(languages.mongodb);
  expect(languageOf(null).word).toBe('SQL');
  expect(Object.values(languages).map((l) => l.word)).toEqual(['SQL', 'SQL', 'SQL', 'query']);
  expect(formatQuery('{"collection":"orders"}', languages.mongodb)).toBe('{"collection": "orders"}');
});

test('what’s said about a query calls it as its language does', () => {
  const another: Language = { ...languages.postgres, word: 'query' };
  const filter = { id: 'f1', name: 'Region', kind: 'text' as const, targets: ['main/where/region'] };
  const noOptions = () => Promise.resolve({ values: [], more: false });
  const shown = (
    <FilterButton filter={filter} value={null} missing targets={[]} loadOptions={noOptions} onChange={() => {}} />
  );
  const button = (language?: Language) => (
    <Provider store={createStore()}>
      <MantineProvider env="test">
        {language ? <LanguageContext.Provider value={language}>{shown}</LanguageContext.Provider> : shown}
      </MantineProvider>
    </Provider>
  );
  const { rerender } = render(button(another));
  expect(screen.getByText('Not found in the query')).toBeTruthy();
  // Outside a chart's editor, such as on a dashboard, it's SQL.
  rerender(button());
  expect(screen.getByText('Not found in the SQL')).toBeTruthy();
});
