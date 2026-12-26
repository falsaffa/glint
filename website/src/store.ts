import { configureStore } from '@reduxjs/toolkit';
import { useDispatch, useSelector, useStore } from 'react-redux';

import { bookmarksReducer } from './features/bookmarks/bookmarksSlice';
import { connectionsReducer } from './features/connections/connectionsSlice';
import { dashboardReducer } from './features/dashboards/dashboardSlice';
import { documentReducer } from './features/documents/documentSlice';
import { foldersReducer } from './features/folders/foldersSlice';
import { notificationsReducer } from './features/notifications/notificationsSlice';
import { queryReducer } from './features/query/querySlice';
import { schemaReducer } from './features/query/schemaSlice';
import { appsReducer } from './features/session/appsSlice';
import { chartColorsReducer } from './features/session/chartColorsSlice';
import { sessionReducer } from './features/session/sessionSlice';
import { usersReducer } from './features/settings/usersSlice';
import { statusReducer } from './features/status/statusSlice';

export function createStore() {
  return configureStore({
    reducer: {
      apps: appsReducer,
      bookmarks: bookmarksReducer,
      chartColors: chartColorsReducer,
      connections: connectionsReducer,
      dashboard: dashboardReducer,
      document: documentReducer,
      folders: foldersReducer,
      notifications: notificationsReducer,
      query: queryReducer,
      schema: schemaReducer,
      session: sessionReducer,
      status: statusReducer,
      users: usersReducer,
    },
    // These development-only checks walk the whole state after every action,
    // which is too slow with thousands of result rows in it.
    middleware: (getDefault) => getDefault({ immutableCheck: false, serializableCheck: false }),
  });
}

type Store = ReturnType<typeof createStore>;
export type RootState = ReturnType<Store['getState']>;
export type AppDispatch = Store['dispatch'];

export const useAppDispatch = useDispatch.withTypes<Store['dispatch']>();
export const useAppSelector = useSelector.withTypes<RootState>();
/** For reading the state when something happens, rather than on every change. */
export const useAppStore = useStore.withTypes<Store>();
