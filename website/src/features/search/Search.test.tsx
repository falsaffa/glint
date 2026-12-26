import { act, fireEvent, render as renderAlone, screen, waitFor, within } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import { Route, Routes } from 'react-router';
import { beforeEach, expect, test, vi } from 'vitest';

import { SearchKind } from '../../gen/glint/v1/search_pb';
import { Role } from '../../gen/glint/v1/session_pb';
import { createStore } from '../../store';
import { renderRoutes } from '../../test-utils';
import { fetchCurrentUser } from '../session/sessionSlice';
import { Marked } from './Marked';
import { SearchBox } from './SearchBox';
import { useRecordOpened } from './useRecordOpened';
import { useSearch } from './useSearch';

const api = vi.hoisted(() => ({
  search: vi.fn(),
  listCreators: vi.fn(),
  listRecentlyOpened: vi.fn(),
  recordOpened: vi.fn(),
  getCurrentUser: vi.fn(),
}));
vi.mock('../../api/clients', () => ({ searchClient: api, sessionClient: api }));

const result = (kind: SearchKind, id: string, name: string, more = {}) => ({
  kind,
  id,
  name,
  chartType: '',
  folderPath: ['Finance', 'Reports'],
  createdBy: 'Ada',
  descriptionMatch: '',
  chartMatch: '',
  moreChartMatches: 0,
  matchedText: [],
  ...more,
});
const revenue = result(SearchKind.CHART, 'c1', 'Monthly revenue', { chartType: 'pie', matchedText: ['revenue'] });
const overview = result(SearchKind.DASHBOARD, 'd1', 'Overview', {
  chartMatch: 'Revenue by city',
  moreChartMatches: 2,
  matchedText: ['Revenue'],
});
const targets = result(SearchKind.DASHBOARD, 'd2', 'This year', { textMatch: '…our revenue targets', matchedText: ['revenue'] });
const sales = result(SearchKind.FOLDER, 'f1', 'Sales', { folderPath: [], createdBy: '' });

beforeEach(() => {
  api.search.mockReset().mockResolvedValue({ results: [revenue, overview, sales], total: 3 });
  api.listRecentlyOpened.mockReset().mockResolvedValue({ results: [sales] });
  api.recordOpened.mockReset().mockResolvedValue({});
  api.listCreators.mockReset().mockResolvedValue({
    creators: [
      { userId: 'u2', name: 'Ben', email: 'ben@example.com' },
      { userId: 'u3', name: 'Ben', email: 'ben2@example.com' },
      { userId: 'u1', name: 'Tess', email: 'tess@example.com' },
    ],
  });
  api.getCurrentUser.mockReset().mockResolvedValue({
    user: { id: 'u1', email: 'tess@example.com', name: 'Tess', role: Role.VIEWER },
  });
});

async function open() {
  const store = createStore();
  await store.dispatch(fetchCurrentUser());
  const page = (
    <>
      <SearchBox />
      <input aria-label="Elsewhere" />
      <div contentEditable data-testid="editor" />
    </>
  );
  const rendered = renderRoutes([{ path: '*', element: page }], '/', store);
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  await screen.findByRole('option', { name: /Sales/ });
  return rendered;
}

const box = () => screen.getByRole('combobox', { name: 'Search' });
const type = (value: string) => fireEvent.change(box(), { target: { value } });
const options = () => screen.getAllByRole('option').filter((o) => o.tagName === 'A');

test('lists what was opened last, then what’s typed', async () => {
  const { router } = await open();
  expect(screen.getByText('Recently opened')).toBeTruthy();
  expect(api.search).not.toHaveBeenCalled();

  type(' reve ');
  await screen.findByText('3 results');
  expect(api.search).toHaveBeenCalledExactlyOnceWith({ query: 'reve', kinds: [], createdById: '' }, expect.anything());
  expect(screen.queryByText('Recently opened')).toBeNull();
  expect(options().map((link) => link.getAttribute('href'))).toEqual(['/charts/c1', '/dashboards/d1', '/browse/f1']);

  const [chart, dashboard] = options();
  expect(within(chart!).getByText('revenue').tagName).toBe('MARK');
  expect(chart!.textContent).toContain('Finance › Reports');
  // The dashboard's name doesn't say why it's here, so the text under it does.
  expect(dashboard!.textContent).toContain('Has the chart “Revenue by city” and 2 more');
  expect(within(dashboard!).getByText('Revenue').tagName).toBe('MARK');

  fireEvent.click(dashboard!);
  await waitFor(() => expect(router.state.location.pathname).toBe('/dashboards/d1'));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

test('a dashboard found by its text shows the part that matched', async () => {
  api.search.mockResolvedValue({ results: [targets], total: 1 });
  await open();
  type('revenue');
  await screen.findByText('1 result');
  expect(options()[0]!.textContent).toContain('…our revenue targets');
  expect(within(options()[0]!).getByText('revenue').tagName).toBe('MARK');
});

test('a document found by its tag says which', async () => {
  const refunds = result(SearchKind.DOCUMENT, 'doc1', 'Why refunds rose', { tagMatch: 'Holidays', matchedText: ['Holidays'] });
  api.search.mockResolvedValue({ results: [refunds], total: 1 });
  await open();
  type('holidays');
  await screen.findByText('1 result');
  expect(options()[0]!.textContent).toContain('Tagged “Holidays”');
  expect(within(options()[0]!).getByText('Holidays').tagName).toBe('MARK');
  expect(options()[0]!.getAttribute('href')).toBe('/documents/doc1');
});

test('an entry in Context found by another name says which, and opens there', async () => {
  const customer = result(SearchKind.CONTEXT, 'e1', 'Customer', {
    folderPath: [],
    chartMatch: 'client',
    matchedText: ['client'],
  });
  api.search.mockResolvedValue({ results: [customer], total: 1 });
  await open();
  type('client');
  await screen.findByText('1 result');
  expect(options()[0]!.textContent).toContain('Also called “client”');
  expect(options()[0]!.getAttribute('href')).toBe('/context/e1');
});

test('the keys choose and open a result', async () => {
  const { router } = await open();
  type('reve');
  await screen.findByText('3 results');
  const chosen = () => options().findIndex((o) => o.getAttribute('aria-selected') === 'true');
  await waitFor(() => expect(chosen()).toBe(0));
  fireEvent.keyDown(box(), { key: 'ArrowDown', code: 'ArrowDown' });
  expect(chosen()).toBe(1);
  expect(box().getAttribute('aria-activedescendant')).toBe(options()[1]!.id);
  fireEvent.keyDown(box(), { key: 'Enter', code: 'Enter' });
  await waitFor(() => expect(router.state.location.pathname).toBe('/dashboards/d1'));
});

test('Enter before the results arrive opens the new first one, not an old one', async () => {
  const { router } = await open();
  type('reve');
  fireEvent.keyDown(box(), { key: 'Enter', code: 'Enter' });
  expect(router.state.location.pathname).toBe('/');
  await waitFor(() => expect(router.state.location.pathname).toBe('/charts/c1'));
});

test('an answer to an older search is ignored', async () => {
  await open();
  let answerFirst: (answer: unknown) => void = () => {};
  api.search.mockReturnValueOnce(new Promise((resolve) => (answerFirst = resolve)));
  type('a');
  await waitFor(() => expect(api.search).toHaveBeenCalledTimes(1));
  // The last results stay until there are new ones.
  expect(options()).toHaveLength(1);
  type('ab');
  await screen.findByText('3 results');
  await act(async () => answerFirst({ results: [], total: 0 }));
  expect(options()).toHaveLength(3);
});

test('filters by kind and creator, without anything typed too', async () => {
  await open();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Charts' }));
  await screen.findByText('Recently changed');
  expect(api.search).toHaveBeenLastCalledWith({ query: '', kinds: [SearchKind.CHART], createdById: '' }, expect.anything());

  fireEvent.click(screen.getByRole('combobox', { name: 'Created by' }));
  // Me first, and people with the same name told apart.
  const people = await screen.findAllByRole('option', { name: /^(Me|Ben)/ });
  expect(people.map((o) => o.textContent)).toEqual(['Me', 'Ben (ben@example.com)', 'Ben (ben2@example.com)']);
  api.search.mockResolvedValue({ results: [], total: 0 });
  fireEvent.click(people[0]!);
  type('zebra');
  await screen.findByText('Nothing found for “zebra”.');
  expect(api.search).toHaveBeenLastCalledWith(
    { query: 'zebra', kinds: [SearchKind.CHART], createdById: 'u1' },
    expect.anything(),
  );

  api.search.mockResolvedValue({ results: [revenue], total: 1 });
  fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
  await screen.findByText('1 result');
  expect(api.search).toHaveBeenLastCalledWith({ query: 'zebra', kinds: [], createdById: '' }, expect.anything());
});

test('someone who hasn’t opened anything sees what changed', async () => {
  api.listRecentlyOpened.mockResolvedValue({ results: [] });
  await open();
  expect(screen.getByText('Recently changed')).toBeTruthy();
});

test('says when there are more, and when the search fails', async () => {
  await open();
  api.search.mockResolvedValue({ results: [revenue], total: 132 });
  type('r');
  expect(await screen.findByText('The best 1 of 132. Type more to narrow them down.')).toBeTruthy();
  api.search.mockRejectedValueOnce(new Error('offline'));
  type('re');
  expect(await screen.findByText('The search didn’t work')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(options()).toHaveLength(1));
});

test('opening a result in a new tab leaves the dialog open', async () => {
  await open();
  fireEvent.click(options()[0]!, { metaKey: true });
  expect(screen.getByRole('dialog', { name: 'Search' })).toBeTruthy();
});

test('the shortcut works while typing, and each search starts afresh', async () => {
  await open();
  type('reve');
  fireEvent.click(screen.getByRole('checkbox', { name: 'Folders' }));
  fireEvent.keyDown(box(), { key: 'Escape', code: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  for (const target of [screen.getByRole('textbox', { name: 'Elsewhere' }), screen.getByTestId('editor')]) {
    // These tests don't run as a Mac, where it's ⌘K.
    fireEvent.keyDown(target, { key: 'k', code: 'KeyK', ctrlKey: true });
    await screen.findByText('Recently opened');
    expect((box() as HTMLInputElement).value).toBe('');
    expect((screen.getByRole('checkbox', { name: 'Folders' }) as HTMLInputElement).checked).toBe(false);
    fireEvent.keyDown(box(), { key: 'Escape', code: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  }
});

test('marks every piece that matched, as plain text', () => {
  const marked = (text: string, pieces: string[]) => {
    const { container, unmount } = renderAlone(
      <MantineProvider env="test">
        <p>
          <Marked text={text} pieces={pieces} />
        </p>
      </MantineProvider>,
    );
    const out = [container.querySelector('p')!.textContent, [...container.querySelectorAll('mark')].map((m) => m.textContent)];
    unmount();
    return out;
  };
  expect(marked('Revenue by city', ['Rev', 'Revenue', 'city'])).toEqual(['Revenue by city', ['Revenue', 'city']]);
  expect(marked('A bar <b>a</b>', ['b'])).toEqual(['A bar <b>a</b>', ['b', 'b', 'b']]);
  expect(marked('Café (all)', ['Café'])).toEqual(['Café (all)', ['Café']]);
  expect(marked('Plain', [])).toEqual(['Plain', []]);
});

test('notes each visit once what’s opened has loaded, and never complains', async () => {
  api.recordOpened.mockRejectedValue(new Error('offline'));
  function Page({ id }: { id: string | null }) {
    useRecordOpened(SearchKind.CHART, id);
    return null;
  }
  const { router } = renderRoutes(
    [
      {
        path: '*',
        element: (
          <Routes>
            <Route path="/loading" element={<Page id={null} />} />
            <Route path="*" element={<Page id="c1" />} />
          </Routes>
        ),
      },
    ],
    '/loading',
  );
  expect(api.recordOpened).not.toHaveBeenCalled();
  await act(() => router.navigate('/charts/c1'));
  expect(api.recordOpened).toHaveBeenCalledExactlyOnceWith({ kind: SearchKind.CHART, id: 'c1' });
  await act(() => router.navigate('/charts/c1'));
  expect(api.recordOpened).toHaveBeenCalledTimes(2);
});

test('what was opened last is listed only once what was just opened is noted', async () => {
  let noted: () => void = () => {};
  api.recordOpened.mockReturnValue(new Promise<void>((resolve) => (noted = resolve)));
  api.listRecentlyOpened.mockReset().mockResolvedValue({ results: [] });
  function Page() {
    useRecordOpened(SearchKind.CHART, 'c1');
    useSearch('', { kinds: [], createdBy: null });
    return null;
  }
  renderRoutes([{ path: '*', element: <Page /> }], '/');
  await waitFor(() => expect(api.recordOpened).toHaveBeenCalled());
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(api.listRecentlyOpened).not.toHaveBeenCalled();
  noted();
  await waitFor(() => expect(api.listRecentlyOpened).toHaveBeenCalled());
});
