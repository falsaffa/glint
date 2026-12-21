import { useEffect } from 'react';

import { useAppDispatch, useAppSelector } from '../../store';
import { fetchFolders } from './foldersSlice';

/** Loads the folders. Call `reload` after changing one. */
export function useFolders() {
  const dispatch = useAppDispatch();
  const state = useAppSelector((root) => root.folders);
  useEffect(() => {
    void dispatch(fetchFolders());
  }, [dispatch]);
  return { ...state, reload: () => dispatch(fetchFolders()) };
}
