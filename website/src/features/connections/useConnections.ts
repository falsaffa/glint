import { useEffect } from 'react';

import { useAppDispatch, useAppSelector } from '../../store';
import { fetchConnections } from './connectionsSlice';

const pollInterval = 1000;

/** Loads the connections, and keeps them fresh while a schema is syncing. */
export function useConnections() {
  const dispatch = useAppDispatch();
  const state = useAppSelector((root) => root.connections);
  const syncing = state.items?.some((c) => c.sync === 'syncing') ?? false;

  useEffect(() => {
    void dispatch(fetchConnections());
  }, [dispatch]);

  useEffect(() => {
    if (!syncing) {
      return;
    }
    const timer = setInterval(() => void dispatch(fetchConnections()), pollInterval);
    return () => clearInterval(timer);
  }, [dispatch, syncing]);

  return state;
}
