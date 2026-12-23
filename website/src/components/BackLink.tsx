import { ActionIcon, Tooltip } from '@mantine/core';
import { useEffect } from 'react';
import { Link } from 'react-router';

import { fetchFolders } from '../features/folders/foldersSlice';
import { useAppDispatch, useAppSelector } from '../store';
import { ArrowLeftIcon } from './icons';

/** An arrow to the left of a page's name, back to where what's open lives. */
export function BackLink({ to, label }: { to: string; label: string }) {
  return (
    <Tooltip label={label} openDelay={300}>
      <ActionIcon component={Link} to={to} variant="subtle" color="gray" size="lg" aria-label={label}>
        <ArrowLeftIcon size={20} />
      </ActionIcon>
    </Tooltip>
  );
}

/**
 * Back to the folder a chart or dashboard is in, named once the folders have
 * loaded. One shared on its own, whose folder is hidden, goes back to Shared
 * with me.
 */
export function BackToFolder({ folderId }: { folderId: string }) {
  const dispatch = useAppDispatch();
  const items = useAppSelector((state) => state.folders.items);
  // A chart or dashboard opened directly, rather than from Browse, hasn't loaded the folders yet.
  const loaded = items !== null;
  useEffect(() => {
    if (!loaded) {
      void dispatch(fetchFolders());
    }
  }, [dispatch, loaded]);
  const name = items?.find((folder) => folder.id === folderId)?.name;
  // Shared on its own, its folder is hidden, and Shared with me is where it's found.
  if (!folderId) {
    return <BackLink to="/browse/shared" label="Back to Shared with me" />;
  }
  return <BackLink to={`/browse/${folderId}`} label={name ? `Back to ${name}` : 'Back to its folder'} />;
}
