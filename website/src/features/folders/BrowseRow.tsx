import { Group, Table, Text } from '@mantine/core';
import { useState, type MouseEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router';

import { BookmarkButton } from '../bookmarks/BookmarkButton';
import type { BookmarkTarget } from '../bookmarks/bookmarksSlice';

export interface RowProps {
  /** Where the row goes: clicking anywhere on it opens this, as its name's link does. */
  to: string;
  icon: ReactNode;
  name: ReactNode;
  kind: string;
  saved?: string;
  /** What its bookmark icon is for, if it has one. */
  bookmark?: BookmarkTarget;
  /** For dragging the row, and dropping on it. */
  rowProps?: Record<string, unknown>;
  children: ReactNode;
}

/** Clicks on these do their own thing, not the row's. Menus count, though they're in a portal, since React passes their clicks up. */
const ownClicks = 'a, button, input, [role="menu"], [role="menuitem"], [role="dialog"]';

/**
 * A folder, chart, or dashboard. It lifts when the pointer or keyboard is on
 * it, and opens when clicked anywhere, so lifting keeps its promise.
 */
export function Row({ to, icon, name, kind, saved, bookmark, rowProps, children }: RowProps) {
  const navigate = useNavigate();
  // The bookmark icon shows on the row being looked at, and on those bookmarked.
  const [active, setActive] = useState(false);
  const open = (event: MouseEvent<HTMLTableRowElement>) => {
    const target = event.target as HTMLElement;
    // Leave selecting text alone, and a click meant for something in the row.
    if (target.closest(ownClicks) || !window.getSelection()?.isCollapsed) {
      return;
    }
    if (event.metaKey || event.ctrlKey) {
      window.open(to, '_blank', 'noopener');
      return;
    }
    void navigate(to);
  };
  return (
    <Table.Tr
      {...rowProps}
      className="glint-lift-row"
      onClick={open}
      onMouseEnter={() => setActive(true)}
      onMouseLeave={() => setActive(false)}
      onFocus={() => setActive(true)}
      onBlur={() => setActive(false)}
    >
      <Table.Td>
        <Group gap="sm" wrap="nowrap" align="flex-start">
          <Text component="span" c="dimmed" mt={3} style={{ display: 'flex' }}>
            {icon}
          </Text>
          {name}
        </Group>
      </Table.Td>
      <Table.Td>
        <Text size="sm" c="dimmed">
          {kind}
        </Text>
      </Table.Td>
      <Table.Td>
        <Text size="sm" c="dimmed">
          {saved}
        </Text>
      </Table.Td>
      <Table.Td w={1}>
        <Group gap={4} wrap="nowrap" justify="flex-end">
          {bookmark && <BookmarkButton target={bookmark} quiet={!active} />}
          {children}
        </Group>
      </Table.Td>
    </Table.Tr>
  );
}
