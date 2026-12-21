import { act, fireEvent, screen, within } from '@testing-library/react';
import { expect, test } from 'vitest';

import { renderRoutes } from '../../test-utils';
import { sqlChanged } from '../query/querySlice';
import { NewMenu } from './NewMenu';

test('New chart on an unsaved chart asks before starting another', async () => {
  const { store } = renderRoutes([{ path: '/query', element: <NewMenu /> }], '/query');
  act(() => {
    store.dispatch(sqlChanged('SELECT 1'));
  });
  const newChart = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'New' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Chart' }));
    return screen.findByRole('dialog', { name: 'Start a new chart?' });
  };

  fireEvent.click(within(await newChart()).getByRole('button', { name: 'Stay' }));
  expect(store.getState().query.sql).toBe('SELECT 1');

  fireEvent.click(within(await newChart()).getByRole('button', { name: 'Start a new chart' }));
  expect(store.getState().query.sql).toBe('');

  // With nothing to lose, it just starts afresh.
  fireEvent.click(screen.getByRole('button', { name: 'New' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Chart' }));
  expect(screen.queryByRole('dialog', { name: 'Start a new chart?' })).toBeNull();
});
