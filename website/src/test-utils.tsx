import { MantineProvider } from '@mantine/core';
import { Notifications } from '@mantine/notifications';
import { render } from '@testing-library/react';
import { Provider } from 'react-redux';
import { createMemoryRouter, RouterProvider, type RouteObject } from 'react-router';

import { createStore } from './store';

/** Renders routes in a data router, as the app has, starting at a path, with any state it has. */
export function renderRoutes(
  routes: RouteObject[],
  path: string | { pathname: string; state?: unknown },
  store = createStore(),
  /** Mounts, unmounts, and mounts again at once, as the app does in development. */
  { strict = false } = {},
) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <Provider store={store}>
      <MantineProvider env="test">
        <Notifications />
        <RouterProvider router={router} />
      </MantineProvider>
    </Provider>,
    { reactStrictMode: strict },
  );
  return { router, store };
}
