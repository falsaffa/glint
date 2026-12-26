import { ActionIcon, Anchor, Button, Group, Indicator, Loader, Popover, Stack, Text, UnstyledButton } from '@mantine/core';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';

import { Callout } from '../../components/Callout';
import { BellIcon } from '../../components/icons';
import { useAppDispatch, useAppSelector } from '../../store';
import { notificationIcon, notificationPath, timeAgo } from './look';
import {
  countUnread,
  fetchNewest,
  fetchOlder,
  markAllRead,
  markRead,
  type Notification,
} from './notificationsSlice';
import { useSeen } from './useSeen';

/** How often the bell looks for new ones, while Glint is in view. */
export const checkEvery = 30_000;

/** The header's bell: how many notifications are unread, and a panel with all of them, back to the first. */
export function NotificationsMenu() {
  const dispatch = useAppDispatch();
  const unread = useAppSelector((state) => state.notifications.unread);
  const [opened, setOpened] = useState(false);

  useEffect(() => {
    const check = () => {
      if (document.visibilityState === 'hidden') {
        return;
      }
      if (opened) {
        // The panel shows what's new, too.
        void dispatch(fetchNewest({ afresh: false }));
      } else {
        void dispatch(countUnread());
      }
    };
    const timer = setInterval(check, checkEvery);
    document.addEventListener('visibilitychange', check);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [dispatch, opened]);

  useEffect(() => {
    void dispatch(countUnread());
  }, [dispatch]);

  const toggle = () => {
    if (!opened) {
      void dispatch(fetchNewest({ afresh: true }));
    }
    setOpened(!opened);
  };

  return (
    <Popover opened={opened} onChange={setOpened} position="bottom-end" width={380} shadow="md" trapFocus>
      <Indicator
        disabled={unread === 0}
        label={unread > 99 ? '99+' : unread}
        size={16}
        offset={5}
        // A click on the count is a click on the bell.
        styles={{ indicator: { pointerEvents: 'none', fontSize: 10, fontWeight: 600, paddingInline: 4 } }}
      >
        <Popover.Target>
          <ActionIcon
            variant="subtle"
            color="gray"
            size={34}
            radius="xl"
            aria-label={unread === 0 ? 'Notifications' : `Notifications, ${unread} unread`}
            onClick={toggle}
          >
            <BellIcon size={18} />
          </ActionIcon>
        </Popover.Target>
      </Indicator>
      <Popover.Dropdown p={0} aria-label="Notifications">
        <Panel onOpen={() => setOpened(false)} />
      </Popover.Dropdown>
    </Popover>
  );
}

function Panel({ onOpen }: { onOpen: () => void }) {
  const dispatch = useAppDispatch();
  const { items, unread, more, loadingOlder, loadedAt, error } = useAppSelector((state) => state.notifications);
  return (
    <>
      <Group justify="space-between" px="sm" py={8} className="glint-notifications-top">
        <Text fw={600} size="sm">
          Notifications
        </Text>
        <Button
          variant="subtle"
          size="compact-xs"
          disabled={unread === 0}
          onClick={() => void dispatch(markAllRead())}
        >
          Mark all as read
        </Button>
      </Group>
      {error && (
        <Callout kind="error" m={6}>
          {error.message}
          {/* Older ones wait for this, rather than trying over and over. */}
          {error.load && (
            <Anchor
              component="button"
              size="sm"
              display="block"
              onClick={() => {
                const oldest = items?.at(-1);
                if (error.load === 'older' && oldest) {
                  void dispatch(fetchOlder(oldest.id));
                } else {
                  void dispatch(fetchNewest({ afresh: true }));
                }
              }}
            >
              Load again
            </Anchor>
          )}
        </Callout>
      )}
      {items === null ? (
        !error && <Loader size="sm" m="md" aria-label="Loading notifications" />
      ) : items.length === 0 ? (
        <Stack align="center" gap={6} p="lg">
          <Text c="dimmed" style={{ display: 'flex' }}>
            <BellIcon size={28} />
          </Text>
          <Text size="sm" fw={500}>
            No notifications yet
          </Text>
          <Text size="xs" c="dimmed" ta="center">
            Glint tells you here when an admin answers your suggestions. Admins also hear about new ones, and when someone
            joins or their access changes.
          </Text>
        </Stack>
      ) : (
        <NotificationList
          items={items}
          now={loadedAt}
          onOpen={onOpen}
          older={more && error?.load !== 'older' && !loadingOlder ? () => void dispatch(fetchOlder(items.at(-1)!.id)) : undefined}
          loading={loadingOlder}
        />
      )}
    </>
  );
}

/** The notifications. Each is marked read once it's been in view for a moment, and scrolling to the end brings older ones. */
function NotificationList({
  items,
  now,
  onOpen,
  older,
  loading,
}: {
  items: Notification[];
  now: number;
  onOpen: () => void;
  /** Loads older ones, if there are any and they aren't on their way. */
  older: (() => void) | undefined;
  loading: boolean;
}) {
  const dispatch = useAppDispatch();
  const list = useSeen(
    items.map((item) => item.id),
    (ids) => {
      const fresh = ids.filter((id) => items.some((item) => item.id === id && !item.read));
      if (fresh.length > 0) {
        void dispatch(markRead(fresh));
      }
    },
  );
  return (
    <div ref={list} className="glint-notifications">
      <ul>
        {items.map((item) => {
          const Icon = notificationIcon(item.target);
          return (
            <li key={item.id} data-seen-id={item.id}>
              <UnstyledButton
                component={Link}
                to={notificationPath(item.target)}
                className="glint-notification"
                data-unread={!item.read || undefined}
                onClick={() => {
                  if (!item.read) {
                    void dispatch(markRead([item.id]));
                  }
                  onOpen();
                }}
              >
                <span className="glint-notification-icon">
                  <Icon />
                </span>
                <span className="glint-notification-text">
                  <Text component="span" size="sm" className="glint-notification-title">
                    {item.title}
                  </Text>
                  {item.detail && (
                    <Text component="span" size="xs" c="dimmed">
                      {item.detail}
                    </Text>
                  )}
                  <Text
                    component="time"
                    size="xs"
                    c="dimmed"
                    dateTime={new Date(item.createdAt).toISOString()}
                    title={new Date(item.createdAt).toLocaleString()}
                  >
                    {timeAgo(item.createdAt, now)}
                  </Text>
                </span>
                <span className="glint-notification-dot" role="img" aria-label={item.read ? 'Read' : 'Unread'} />
              </UnstyledButton>
            </li>
          );
        })}
      </ul>
      {older && <End onReached={older} />}
      {loading && <Loader size="xs" mx="auto" my="sm" display="block" aria-label="Loading older notifications" />}
    </div>
  );
}

/** Below the last one: loads older ones as it comes near. */
function End({ onReached }: { onReached: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const reached = useRef(onReached);
  useEffect(() => {
    reached.current = onReached;
  });
  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          reached.current();
        }
      },
      { root: ref.current?.parentElement, rootMargin: '0px 0px 160px' },
    );
    if (ref.current) {
      observer.observe(ref.current);
    }
    return () => observer.disconnect();
  }, []);
  return <div ref={ref} style={{ height: 1 }} />;
}
