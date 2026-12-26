import '@mantine/core/styles.css';
import '../design/brand.css';
import './page.css';

import { MantineProvider, type MantineColorSchemeManager } from '@mantine/core';
import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';

import { baseTheme } from '../design/base';
import { ChartView } from './ChartView';

/*
 * The page that AI apps show in a conversation when one of Glint's tools shows a
 * chart. vite.mcp.config.ts builds it into one file, which the server gives out
 * over MCP. It runs in the app's sandbox, and can't reach Glint or anything else.
 */

/** The sandbox has no storage. The app says whether it's light or dark, and otherwise the computer does. */
const forgetful: MantineColorSchemeManager = {
  get: (fallback) => fallback,
  set: () => {},
  subscribe: () => {},
  unsubscribe: () => {},
  clear: () => {},
};

function Page() {
  const [theme, setTheme] = useState<'light' | 'dark'>();
  return (
    <MantineProvider theme={baseTheme} defaultColorScheme="auto" forceColorScheme={theme} colorSchemeManager={forgetful}>
      <ChartView onTheme={setTheme} />
    </MantineProvider>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Page />
  </StrictMode>,
);
