import '@mantine/core/styles.css';

import { MantineProvider } from '@mantine/core';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';

import { App } from './App';
import { createStore } from './store';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Provider store={createStore()}>
      <MantineProvider defaultColorScheme="auto">
        <App />
      </MantineProvider>
    </Provider>
  </StrictMode>,
);
