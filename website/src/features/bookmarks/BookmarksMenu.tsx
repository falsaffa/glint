import {
  ActionIcon,
  Box,
  Group,
  Loader,
  NavLink,
  Popover,
  Stack,
  Text,
  Tooltip,
  VisuallyHidden,
} from '@mantine/core';
import { useEffect, useState, type ComponentPropsWithRef, type KeyboardEvent } from 'react';
import { Link } from 'react-router';

import { Callout } from '../../components/Callout';
import { BookmarkIcon, GripIcon } from '../../components/icons';
import { useAppDispatch, useAppSelector } from '../../store';
import {
  bookmarkKey,
  bookmarksErrorDismissed,
  fetchBookmarks,
  reorderBookmarks,
  setBookmarked,
  type Bookmark,
} from './bookmarksSlice';
import { bookmarkIconOf, bookmarkPath } from './look';
import { moved, useBookmarkDrag } from './useBookmarkDrag';

/** The header's Bookmarks, beside the bell: everything the user bookmarked, in an order they can change. */
export function BookmarksMenu() {
  const dispatch = useAppDispatch();
  const { items, error } = useAppSelector((state) => state.bookmarks);
  const [opened, setOpened] = useState(false);

  useEffect(() => {
    void dispatch(fetchBookmarks());
  }, [dispatch]);

  const toggle = () => {
    if (!opened) {
      dispatch(bookmarksErrorDismissed());
      // Names, and what the user can see, may have changed since.
      void dispatch(fetchBookmarks());
    }
    setOpened(!opened);
  };

  return (
    <Popover opened={opened} onChange={setOpened} position="bottom-end" width={340} shadow="md" trapFocus>
      <Popover.Target>
        <BookmarksButton onClick={toggle} />
      </Popover.Target>
      <Popover.Dropdown p={6} aria-label="Bookmarks">
        {error && (
          <Callout kind="error" mb={6}>
            {error}
          </Callout>
        )}
        {items === null ? (
          !error && <Loader size="sm" m="sm" aria-label="Loading bookmarks" />
        ) : items.length === 0 ? (
          <Stack align="center" gap={6} p="lg">
            <Text c="dimmed" style={{ display: 'flex' }}>
              <BookmarkIcon size={28} />
            </Text>
            <Text size="sm" fw={500}>
              No bookmarks yet
            </Text>
            <Text size="xs" c="dimmed" ta="center">
              Bookmark a chart, dashboard, document, or folder with the bookmark icon beside its name.
            </Text>
          </Stack>
        ) : (
          <BookmarkList items={items} onOpen={() => setOpened(false)} />
        )}
      </Popover.Dropdown>
    </Popover>
  );
}

/** The icon that opens the list, which gives it the rest of its props. It's never filled in: that means bookmarked. */
function BookmarksButton(target: Omit<ComponentPropsWithRef<'button'>, 'color' | 'style'>) {
  return (
    <Tooltip
      label="Bookmarks"
      events={{ hover: true, focus: true, touch: false }}
      // Its open list says enough.
      disabled={target['aria-expanded'] === true}
    >
      <ActionIcon {...target} variant="subtle" color="gray" size={34} radius="xl" aria-label="Bookmarks">
        <BookmarkIcon size={18} />
      </ActionIcon>
    </Tooltip>
  );
}

/** The bookmarks, which can be dragged by their row, or moved with the arrow keys on their handle. */
function BookmarkList({ items, onOpen }: { items: Bookmark[]; onOpen: () => void }) {
  const dispatch = useAppDispatch();
  const { shown, dragging, listProps, itemProps } = useBookmarkDrag(items);
  const [announcement, setAnnouncement] = useState('');

  const onHandleKey = (event: KeyboardEvent, index: number) => {
    const to = index + (event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0);
    if (to === index) {
      return;
    }
    event.preventDefault();
    if (to >= 0 && to < items.length) {
      void dispatch(reorderBookmarks(moved(items, index, to)));
      setAnnouncement(`${items[index]?.name} is now ${to + 1} of ${items.length}`);
    }
  };

  return (
    // Not a ScrollArea, which grows to fit a long name instead of cutting it short.
    <Box mah="min(480px, 70dvh)" style={{ overflowY: 'auto' }}>
      <VisuallyHidden aria-live="polite">{announcement}</VisuallyHidden>
      <Stack component="ul" gap={2} m={0} p={0} style={{ listStyle: 'none' }} {...listProps}>
        {shown.map((item, index) => {
          const key = bookmarkKey(item);
          const Icon = bookmarkIconOf(item);
          return (
            <Group
              key={key}
              component="li"
              gap={2}
              wrap="nowrap"
              {...itemProps(key)}
              style={{ opacity: dragging === key ? 0.4 : 1 }}
            >
              <ActionIcon
                variant="transparent"
                color="gray"
                size="sm"
                aria-label={`Move ${item.name}`}
                aria-description="Press the up or down arrow key"
                style={{ cursor: 'grab' }}
                onKeyDown={(event) => onHandleKey(event, index)}
              >
                <GripIcon size={14} />
              </ActionIcon>
              <NavLink
                component={Link}
                to={bookmarkPath(item)}
                onClick={onOpen}
                // The row is what's dragged, not the link's address.
                draggable={false}
                label={item.name}
                title={item.name}
                description={item.folderName || undefined}
                leftSection={<Icon />}
                noWrap
                py={6}
                px="xs"
                miw={0}
                style={{ borderRadius: 'var(--mantine-radius-sm)' }}
              />
              <Tooltip label="Remove bookmark" openDelay={300}>
                <ActionIcon
                  variant="subtle"
                  aria-label={`Remove the bookmark for ${item.name}`}
                  onClick={() => void dispatch(setBookmarked({ target: item, on: false }))}
                >
                  <BookmarkIcon filled />
                </ActionIcon>
              </Tooltip>
            </Group>
          );
        })}
      </Stack>
    </Box>
  );
}
