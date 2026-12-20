import { MantineProvider } from '@mantine/core';
import { render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { beforeEach, expect, test, vi } from 'vitest';

import { createStore } from '../../store';
import { StatusCard } from './StatusCard';

const getStatus = vi.hoisted(() => vi.fn());
vi.mock('../../api/clients', () => ({ statusClient: { getStatus } }));

beforeEach(() => {
  getStatus.mockReset();
});

function renderCard() {
  render(
    <Provider store={createStore()}>
      <MantineProvider>
        <StatusCard />
      </MantineProvider>
    </Provider>,
  );
}

test('shows the state of each dependency', async () => {
  getStatus.mockResolvedValue({ databaseOk: true, queueOk: false });
  renderCard();
  expect(await screen.findAllByText('Working')).toHaveLength(2);
  expect(screen.getAllByText('Unavailable')).toHaveLength(1);
});

test('explains when the server is unreachable', async () => {
  getStatus.mockRejectedValue(new Error('network'));
  renderCard();
  expect(await screen.findByText("Can't reach the Glint server")).toBeTruthy();
});
