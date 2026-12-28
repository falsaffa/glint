import '@mantine/core/styles.css';
import '@mantine/notifications/styles.css';
import '@fontsource-variable/inter';
import './design/audit.css';
import './design/brand.css';
import './design/lift.css';
import './design/loading.css';
import './design/nav.css';
import './design/schema.css';
import './design/home.css';
import './design/glow.css';
import './design/notifications.css';
import './design/table.css';
import './design/search.css';
import './design/text.css';

import { MantineProvider } from '@mantine/core';
import { Notifications } from '@mantine/notifications';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { createBrowserRouter, RouterProvider } from 'react-router';

import { setSessionEndedHandler } from './api/clients';
import { App } from './App';
import { cssVariablesResolver, theme } from './design/theme';
import { sessionEnded } from './features/session/sessionSlice';
import { createStore } from './store';

const store = createStore();
// A data router, which warning before leaving unsaved changes needs. App has the routes.
const router = createBrowserRouter([{ path: '*', element: <App /> }]);
setSessionEndedHandler(() => store.dispatch(sessionEnded()));

// Asks for Inter now, rather than when the first text shows. Charts measure
// their text once, so one drawn before Inter arrives has its labels out of place.
void document.fonts.load("1rem 'Inter Variable'");

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Provider store={store}>
      <MantineProvider theme={theme} cssVariablesResolver={cssVariablesResolver} defaultColorScheme="auto">
        <Notifications position="top-center" />
        <RouterProvider router={router} />
      </MantineProvider>
    </Provider>
  </StrictMode>,
);
