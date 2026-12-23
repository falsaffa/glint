import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

import { FolderAccess } from '../../gen/glint/v1/folder_pb';
import { renderRoutes } from '../../test-utils';
import { DashboardPage } from './DashboardPage';
import { textName } from './TextSection';

const api = vi.hoisted(() => ({
  getDashboard: vi.fn(),
  runDashboardChart: vi.fn(),
  updateDashboard: vi.fn(),
  createDashboard: vi.fn(),
  listFolders: vi.fn(),
  recordOpened: vi.fn(),
}));
vi.mock('../../api/clients', () => ({ dashboardClient: api, folderClient: api, searchClient: api }));
vi.mock('../../charts/EChart', () => ({ default: () => <div role="img" /> }));

const text = (id: string, markdown: string, row: number, height = 4) => ({
  id,
  markdown,
  place: { column: 0, row, width: 32, height },
});
const chart = (id: string, title: string, row: number) => ({
  id,
  title,
  description: '',
  connectionId: '',
  sql: 'SELECT 1',
  config: '{"version": 1, "type": "pie", "slices": {"column": "city"}, "value": {"column": "total"}}',
  place: { column: 0, row, width: 16, height: 12 },
  filters: [],
});
const dashboard = (texts: object[], charts: object[] = [], access = FolderAccess.ADMIN) => ({
  dashboard: { id: 'b1', folderId: 'f', name: 'Sales', description: '', version: 2n, access, charts, texts, filters: [] },
});

beforeEach(() => {
  api.recordOpened.mockReset().mockResolvedValue({});
  api.listFolders.mockReset().mockResolvedValue({ folders: [] });
  api.getDashboard
    .mockReset()
    .mockResolvedValue(dashboard([text('t', '# Targets\n\nWe aim **high**', 0)], [chart('c', 'Revenue', 4)]));
  api.updateDashboard
    .mockReset()
    .mockImplementation(({ id, version, input }) =>
      Promise.resolve({ dashboard: { id, folderId: 'f', version: version + 1n, ...input } }),
    );
});

function open() {
  return renderRoutes(
    [
      { path: '/dashboards/:dashboardId', element: <DashboardPage /> },
      { path: '*', element: <p>Elsewhere</p> },
    ],
    '/dashboards/b1',
  );
}
async function edit() {
  const view = open();
  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  await screen.findByRole('button', { name: 'Add' });
  return view;
}
const section = (name: string) => screen.getByRole('group', { name });
const button = (name: string) => screen.getByRole('button', { name });
const box = () => screen.getByRole('textbox', { name: /^Markdown of/ });
async function addText() {
  fireEvent.click(button('Add'));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Text' }));
  return screen.findByRole('textbox', { name: 'Markdown of Empty text' });
}
async function save() {
  fireEvent.click(button('Save'));
  await screen.findByRole('button', { name: 'Edit' });
  return api.updateDashboard.mock.lastCall![0].input;
}

test('text shows rendered on the grid, with nothing to change it', async () => {
  api.getDashboard.mockResolvedValue(dashboard([text('t', '# Targets', 0)], [], FolderAccess.VIEWER));
  open();
  expect(await screen.findByRole('heading', { name: 'Targets' })).toBeTruthy();
  expect(section('Targets').parentElement!.style.gridRow).toBe('1 / span 4');
  fireEvent.doubleClick(screen.getByRole('heading', { name: 'Targets' }));
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.queryByRole('button', { name: /Move|Resize|Remove|Edit Targets/ })).toBeNull();
  // There are no queries to run again.
  expect(button('Refresh').hasAttribute('disabled')).toBe(true);
});

test('text is added at the bottom, written in place, and saved', async () => {
  await edit();
  const writing = await addText();
  expect(document.activeElement).toBe(writing);
  fireEvent.change(writing, { target: { value: '## Notes\n\nSee *below*' } });
  // An S typed in it is only a letter.
  fireEvent.keyDown(writing, { key: 's' });
  fireEvent.keyDown(box(), { key: 'Escape' });
  expect(await screen.findByRole('heading', { name: 'Notes' })).toBeTruthy();
  expect(screen.queryByRole('textbox', { name: /^Markdown/ })).toBeNull();
  expect(document.activeElement).toBe(button('Edit Notes'));

  const input = await save();
  expect(input.texts).toEqual([
    text('t', '# Targets\n\nWe aim **high**', 0),
    { ...text('', '## Notes\n\nSee *below*', 16), id: expect.stringMatching(/^[0-9a-f-]{36}$/) },
  ]);
  expect(api.updateDashboard).toHaveBeenCalledTimes(1);
});

test('the pencil or a double-click writes, and going elsewhere stops', async () => {
  await edit();
  fireEvent.click(button('Edit Targets'));
  expect((box() as HTMLTextAreaElement).value).toBe('# Targets\n\nWe aim **high**');
  act(() => button('Add').focus());
  expect(screen.queryByRole('textbox', { name: /^Markdown/ })).toBeNull();

  fireEvent.doubleClick(await screen.findByRole('heading', { name: 'Targets' }));
  fireEvent.change(box(), { target: { value: 'Changed' } });
  // Saving while still writing takes what's typed.
  expect((await save()).texts[0].markdown).toBe('Changed');
});

test('text moves and resizes with the keyboard, among the charts, down to 2 high', async () => {
  await edit();
  const resize = () => button('Resize Targets');
  for (let i = 0; i < 4; i++) {
    fireEvent.keyDown(resize(), { key: 'ArrowUp' });
  }
  expect(section('Targets').parentElement!.style.gridRow).toBe('1 / span 2');
  // The chart below floated up with it.
  expect(screen.getByRole('region', { name: 'Revenue' }).parentElement!.style.gridRow).toBe('3 / span 12');
  // Moved onto the text, the chart pushes it down.
  fireEvent.keyDown(button('Move Revenue'), { key: 'ArrowUp' });
  const input = await save();
  expect(input.charts[0].place.row).toBe(0);
  expect(input.texts[0].place).toEqual({ column: 0, row: 12, width: 32, height: 2 });
});

test('text is duplicated and removed', async () => {
  await edit();
  fireEvent.click(button('Duplicate Targets'));
  expect(screen.getAllByRole('group', { name: 'Targets' })).toHaveLength(2);
  fireEvent.click(screen.getAllByRole('button', { name: 'Remove Targets' })[0]!);
  const input = await save();
  expect(input.texts).toHaveLength(1);
  expect(input.texts[0].id).not.toBe('t');
  expect([input.charts[0].place.row, input.texts[0].place.row]).toEqual([0, 12]);
});

test('empty text says so, and isn’t a change or saved', async () => {
  await edit();
  fireEvent.keyDown(await addText(), { key: 'Escape' });
  expect(within(section('Empty text')).getByText('Empty text')).toBeTruthy();
  expect(button('Save').hasAttribute('disabled')).toBe(true);
  fireEvent.change(screen.getByRole('textbox', { name: 'Dashboard name' }), { target: { value: 'New' } });
  expect((await save()).texts).toHaveLength(1);
});

test('Cancel drops changes to text, and leaving with them asks', async () => {
  const { router } = await edit();
  fireEvent.click(button('Edit Targets'));
  fireEvent.change(box(), { target: { value: 'Changed' } });
  await act(() => router.navigate('/browse'));
  fireEvent.click(within(await screen.findByRole('dialog', { name: 'Leave without saving?' })).getByText('Stay'));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  fireEvent.click(button('Cancel'));
  fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
  expect(await screen.findByRole('heading', { name: 'Targets' })).toBeTruthy();
  expect(api.updateDashboard).not.toHaveBeenCalled();
});

test('says how many characters are left, near the limit', async () => {
  await edit();
  const writing = await addText();
  expect(writing.getAttribute('maxlength')).toBe('10000');
  fireEvent.change(writing, { target: { value: 'a'.repeat(9_500) } });
  expect(screen.queryByText(/left$/)).toBeNull();
  fireEvent.change(writing, { target: { value: 'a'.repeat(9_999) } });
  expect(screen.getByText('1 character left')).toBeTruthy();
});

test('at 50 of a kind, adding more is off and says why', async () => {
  api.getDashboard.mockResolvedValue(dashboard(Array.from({ length: 50 }, (_, i) => text(`t${i}`, `T${i}`, i * 4))));
  await edit();
  fireEvent.click(button('Add'));
  const item = await screen.findByRole('menuitem', { name: /^Text/ });
  expect(item.hasAttribute('disabled') || item.hasAttribute('data-disabled')).toBe(true);
  expect(within(item).getByText('A dashboard holds at most 50 text sections.')).toBeTruthy();
  expect(screen.getByRole('menuitem', { name: 'New chart' }).hasAttribute('data-disabled')).toBe(false);
  fireEvent.click(button('Duplicate T0'));
  expect(screen.getAllByRole('group', { name: 'T0' })).toHaveLength(1);
});

test('text that doesn’t fit scrolls, and shows there’s more', async () => {
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(500);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100);
  open();
  const scroller = await screen.findByRole('region', { name: 'Targets, scrolls' });
  expect(scroller.tabIndex).toBe(0);
  expect(screen.getByTestId('more-text')).toBeTruthy();
  scroller.scrollTop = 400;
  fireEvent.scroll(scroller);
  await waitFor(() => expect(screen.queryByTestId('more-text')).toBeNull());
  vi.restoreAllMocks();
});

test('text is called by the start of its first line', () => {
  expect(textName('\n\n## Targets\nmore')).toBe('Targets');
  expect(textName('- [plan](x)')).toBe('[plan](x)');
  expect(textName('---\n> Quote')).toBe('Quote');
  expect(textName(' \n')).toBe('Empty text');
  expect(textName('A very long first line that goes on for much too long')).toBe('A very long first line that goes on for…');
});
