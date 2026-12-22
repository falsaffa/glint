import {
  ActionIcon,
  Alert,
  Box,
  Button,
  Group,
  Loader,
  NavLink,
  Popover,
  Stack,
  Text,
  Tooltip,
  VisuallyHidden,
} from '@mantine/core';
import { useEffect, useState, type DragEvent, type KeyboardEvent } from 'react';
import { Link } from 'react-router';

import { chartIconOf } from '../../components/chartIcons';
import { BookmarkIcon, DashboardIcon, FolderIcon, GripIcon } from '../../components/icons';
import { useAppDispatch, useAppSelector } from '../../store';
import {
  bookmarkKey,
  bookmarksErrorDismissed,
  fetchBookmarks,
  reorderBookmarks,
  setBookmarked,
  type Bookmark,
} from './bookmarksSlice';

const pages = { chart: 'charts', dashboard: 'dashboards', folder: 'browse' };

const iconOf = ({ kind, chartType }: Bookmark) =>
  kind === 'folder' ? FolderIcon : kind === 'dashboard' ? DashboardIcon : chartIconOf(chartType);

// Other drags, such as text or Browse's folders, aren't ours.
const dragType = 'application/x-glint-bookmark';

/** Moves an item to another place in a list. */
function moved<T>(list: T[], from: number, to: number): T[] {
  const out = [...list];
  out.splice(to, 0, ...out.splice(from, 1));
  return out;
}

/** The header's Bookmarks: everything the user bookmarked, in an order they can change. */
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
    <Popover opened={opened} onChange={setOpened} position="bottom-start" width={340} shadow="md" trapFocus>
      <Popover.Target>
        <Button
          size="compact-md"
          variant={opened ? 'light' : 'subtle'}
          color={opened ? undefined : 'gray'}
          leftSection={<BookmarkIcon />}
          onClick={toggle}
        >
          Bookmarks
        </Button>
      </Popover.Target>
      <Popover.Dropdown p={6} aria-label="Bookmarks">
        {error && (
          <Alert color="red" mb={6}>
            {error}
          </Alert>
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
              Bookmark a chart, dashboard, or folder with the bookmark icon beside its name.
            </Text>
          </Stack>
        ) : (
          <BookmarkList items={items} onOpen={() => setOpened(false)} />
        )}
      </Popover.Dropdown>
    </Popover>
  );
}

/** The bookmarks, which can be dragged by their row, or moved with the arrow keys on their handle. */
function BookmarkList({ items, onOpen }: { items: Bookmark[]; onOpen: () => void }) {
  const dispatch = useAppDispatch();
  // While dragging, the order so far. It's saved on dropping, and forgotten otherwise.
  const [drag, setDrag] = useState<{ key: string; order: Bookmark[] } | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const shown = drag?.order ?? items;

  const dragProps = (key: string) => ({
    draggable: true,
    onDragStart: (event: DragEvent) => {
      event.dataTransfer?.setData(dragType, key);
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move';
      }
      setDrag({ key, order: items });
    },
    onDragOver: (event: DragEvent) => {
      if (!drag) {
        return;
      }
      event.preventDefault();
      const from = drag.order.findIndex((item) => bookmarkKey(item) === drag.key);
      const to = drag.order.findIndex((item) => bookmarkKey(item) === key);
      if (from !== to) {
        setDrag({ ...drag, order: moved(drag.order, from, to) });
      }
    },
    onDrop: (event: DragEvent) => {
      if (drag) {
        event.preventDefault();
        void dispatch(reorderBookmarks(drag.order));
        setDrag(null);
      }
    },
    onDragEnd: () => setDrag(null),
  });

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
      <Stack component="ul" gap={2} m={0} p={0} style={{ listStyle: 'none' }}>
        {shown.map((item, index) => {
          const key = bookmarkKey(item);
          const Icon = iconOf(item);
          return (
            <Group
              key={key}
              component="li"
              gap={2}
              wrap="nowrap"
              {...dragProps(key)}
              style={{ opacity: drag?.key === key ? 0.4 : 1 }}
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
                to={`/${pages[item.kind]}/${item.id}`}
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
