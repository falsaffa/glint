import { AccordionChevron, ActionIcon, Divider, Group, NavLink, Text, Tooltip, type NavLinkProps } from '@mantine/core';
import { useState, type MouseEvent, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';

import type { Folder } from './foldersSlice';
import { FolderIcon, SharedIcon } from '../../components/icons';
import { childrenOf, isPersonal, pathTo } from './tree';

interface Props {
  folders: Folder[];
  selected: string | null;
  /** Called when a folder is chosen. With `linkTo`, folders are links instead. */
  onSelect?: (id: string) => void;
  /** Where each folder links to, for a tree that navigates. */
  linkTo?: (id: string) => string;
  /** A folder to show open before anything is selected, such as where the item being moved is now. */
  reveal?: string | null;
  /** Folders that can't be chosen. They still open, to choose what's inside. */
  disabled?: Set<string>;
  /** Makes the Organization heading a choice too, for the top of the organization's folders. */
  topLevel?: { selected: boolean; onSelect: () => void };
  /** Adds a + beside the Organization heading, to make a folder there. */
  onCreateInOrganization?: () => void;
  /** More props for each folder's row, such as for dragging it. */
  itemProps?: (folder: Folder) => Record<string, unknown>;
  /** More props for the Organization heading, such as for dropping on it. */
  organizationProps?: Record<string, unknown>;
  /** Adds Shared with me under My Folder, linking to `to`, as Browse has. */
  sharedWithMe?: { to: string; active: boolean };
}

/**
 * My Folder, Shared with me if asked for, then other people's My Folders
 * shared with the user, then the organization's folders, each opening to show
 * what's inside.
 */
export function FolderTree({
  folders,
  selected,
  onSelect,
  linkTo,
  reveal = null,
  disabled,
  topLevel,
  onCreateInOrganization,
  itemProps,
  organizationProps,
  sharedWithMe,
}: Props) {
  // The selected folder and those above it are open, so it's in view, also when it's chosen elsewhere.
  const opening = () => pathTo(folders, selected ?? reveal).map((folder) => folder.id);
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(opening()));
  const [shown, setShown] = useState(selected);
  if (shown !== selected) {
    setShown(selected);
    setOpen(new Set([...open, ...opening()]));
  }
  const navigate = useNavigate();
  const top = childrenOf(folders, null);
  const mine = top.filter(isPersonal);
  const shared = top.filter((folder) => !isPersonal(folder));

  function toggle(id: string, opened: boolean) {
    const next = new Set(open);
    if (opened) {
      next.add(id);
    } else {
      next.delete(id);
    }
    setOpen(next);
  }

  const node = (folder: Folder): ReactNode => {
    const inside = childrenOf(folders, folder.id);
    const off = disabled?.has(folder.id) ?? false;
    const props = {
      label: folder.name,
      leftSection: <FolderIcon size={16} />,
      active: folder.id === selected,
      // Mantine only styles a disabled NavLink, so this says so and ignores the click.
      disabled: off,
      'aria-disabled': off || undefined,
      opened: open.has(folder.id),
      childrenOffset: 'sm',
      disableRightSectionRotation: true,
      // Choosing a folder opens it, and choosing it again closes it.
      onClick: (event: MouseEvent) => {
        if (off) {
          event.preventDefault();
          toggle(folder.id, !open.has(folder.id));
          return;
        }
        toggle(folder.id, folder.id !== selected || !open.has(folder.id));
        onSelect?.(folder.id);
        // NavLink stops a link with folders inside from going anywhere, so this goes instead.
        if (linkTo && !event.defaultPrevented) {
          event.preventDefault();
          void navigate(linkTo(folder.id));
        }
      },
      rightSection:
        inside.length > 0 ? (
          <Text
            component="span"
            // A shortcut for the mouse, to open or close without choosing. The keyboard chooses twice instead.
            aria-hidden
            size="sm"
            c="dimmed"
            px={4}
            onClick={(event) => {
              event.stopPropagation();
              event.preventDefault();
              toggle(folder.id, !open.has(folder.id));
            }}
          >
            <AccordionChevron
              size={14}
              style={{ display: 'block', transform: open.has(folder.id) ? undefined : 'rotate(-90deg)' }}
            />
          </Text>
        ) : null,
      children: inside.length > 0 ? inside.map(node) : null,
    } satisfies NavLinkProps & { onClick: (event: MouseEvent) => void; 'aria-disabled'?: boolean };
    return linkTo ? (
      <NavLink key={folder.id} component={Link} to={linkTo(folder.id)} {...props} {...itemProps?.(folder)} />
    ) : (
      <NavLink key={folder.id} component="button" type="button" {...props} {...itemProps?.(folder)} />
    );
  };

  return (
    <nav aria-label="Folders">
      {mine.filter((folder) => folder.myFolder).map(node)}
      {sharedWithMe && (
        <NavLink
          component={Link}
          to={sharedWithMe.to}
          label="Shared with me"
          leftSection={<SharedIcon size={16} />}
          active={sharedWithMe.active}
          aria-current={sharedWithMe.active ? 'page' : undefined}
        />
      )}
      {mine.filter((folder) => !folder.myFolder).map(node)}
      {topLevel ? (
        <NavLink
          component="button"
          type="button"
          mt="xs"
          label="Organization"
          description="Top level"
          active={topLevel.selected}
          onClick={topLevel.onSelect}
        />
      ) : (
        <Group
          role="group"
          aria-label="Organization"
          gap={4}
          wrap="nowrap"
          my="xs"
          style={{ borderRadius: 'var(--mantine-radius-sm)' }}
          {...organizationProps}
        >
          <Divider label="Organization" labelPosition="left" style={{ flex: 1 }} />
          {onCreateInOrganization && (
            <Tooltip label="New organization folder">
              <ActionIcon
                variant="subtle"
                color="gray"
                size="sm"
                aria-label="New organization folder"
                onClick={onCreateInOrganization}
              >
                +
              </ActionIcon>
            </Tooltip>
          )}
        </Group>
      )}
      {shared.length === 0 && (
        <Text size="sm" c="dimmed" px="sm">
          No folders yet.
        </Text>
      )}
      {shared.map(node)}
    </nav>
  );
}
