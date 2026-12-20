import '@mantine/core/styles.css';

import { MantineProvider } from '@mantine/core';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { BrowserRouter } from 'react-router';

import { setSessionEndedHandler } from './api/clients';
import { App } from './App';
import { sessionEnded } from './features/session/sessionSlice';
import { createStore } from './store';

const store = createStore();
setSessionEndedHandler(() => store.dispatch(sessionEnded()));

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Provider store={store}>
      <MantineProvider defaultColorScheme="auto">
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </MantineProvider>
    </Provider>
  </StrictMode>,
);
