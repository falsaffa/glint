import { Button, Tooltip, type ButtonProps } from '@mantine/core';
import type { ComponentPropsWithRef } from 'react';
import { matchPath, useLocation } from 'react-router';

import { useAppSelector } from '../../store';
import { atLeast } from '../folders/foldersSlice';
import { cannotCreateHere, NewItemMenu } from '../folders/NewItemMenu';
import { browsedFolder } from '../folders/tree';

/**
 * The header's New button: a new chart, dashboard, or document. In Browse, it
 * goes in the folder being looked at, and New is off if nothing can be added to
 * it. Elsewhere, it goes beside the dashboard or document open now.
 */
export function NewMenu() {
  const { pathname } = useLocation();
  // The Browse page loads them.
  const folders = useAppSelector((s) => s.folders.items);
  const dashboardFolder = useAppSelector((s) => s.dashboard.saved?.folderId);
  const documentFolder = useAppSelector((s) => s.document.saved?.folderId);
  const browse = matchPath('/browse/:folderId?', pathname);
  const browsed = browse && folders ? browsedFolder(folders, browse.params.folderId) : undefined;

  const here = browse
    ? (browsed?.id ?? browse.params.folderId)
    : pathname.startsWith('/dashboards/')
      ? dashboardFolder
      : pathname.startsWith('/documents/')
        ? documentFolder
        : undefined;

  return (
    <NewItemMenu folderId={here}>
      <NewButton disabledReason={browsed && !atLeast(browsed.access, 'editor') ? cannotCreateHere : undefined} />
    </NewItemMenu>
  );
}

type NewButtonProps = ButtonProps & ComponentPropsWithRef<'button'> & { disabledReason?: string };

/** The pill that opens the menu, which gives it the rest of its props. */
function NewButton({ disabledReason, onClick, ...target }: NewButtonProps) {
  const blocked = disabledReason !== undefined;
  return (
    <Tooltip label={disabledReason} disabled={!blocked} events={{ hover: true, focus: true, touch: false }}>
      {/* Not the disabled attribute: a disabled button gets no pointer events, so its tooltip wouldn't show. */}
      <Button
        {...target}
        size="sm"
        radius="xl"
        rightSection={<span aria-hidden>▾</span>}
        aria-disabled={blocked || undefined}
        aria-description={disabledReason}
        data-disabled={blocked || undefined}
        onClick={blocked ? undefined : onClick}
      >
        New
      </Button>
    </Tooltip>
  );
}
