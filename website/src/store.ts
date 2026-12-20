import { configureStore } from '@reduxjs/toolkit';
import { useDispatch, useSelector } from 'react-redux';

import { sessionReducer } from './features/session/sessionSlice';
import { statusReducer } from './features/status/statusSlice';

export function createStore() {
  return configureStore({ reducer: { session: sessionReducer, status: statusReducer } });
}

type Store = ReturnType<typeof createStore>;
export type RootState = ReturnType<Store['getState']>;

export const useAppDispatch = useDispatch.withTypes<Store['dispatch']>();
export const useAppSelector = useSelector.withTypes<RootState>();
