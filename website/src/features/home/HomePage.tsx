import { Button, Container, Group, Paper, Skeleton, Stack, Text, Title, Tooltip } from '@mantine/core';
import { useEffect, useState, type ComponentType, type CSSProperties, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';

import { Callout } from '../../components/Callout';
import { BookmarkIcon, ChartIcon } from '../../components/icons';
import { SearchKind } from '../../gen/glint/v1/search_pb';
import { useAppDispatch, useAppSelector, useAppStore } from '../../store';
import { bookmarkKey, bookmarksErrorDismissed, fetchBookmarks, type Bookmark } from '../bookmarks/bookmarksSlice';
import { bookmarkIconOf, bookmarkPath } from '../bookmarks/look';
import { useBookmarkDrag } from '../bookmarks/useBookmarkDrag';
import { noQueryableConnection } from '../connections/AddConnection';
import { useConnections } from '../connections/useConnections';
import { kinds, type Kind } from '../search/kinds';
import { useSearch } from '../search/useSearch';
import { useIsAdmin } from '../session/useIsAdmin';
import { useRole } from '../session/useRole';
import { Backdrop } from './Backdrop';
import { greeting, sayings, timeOfDay } from './greetings';

/** The most bookmarks shown here. The header's menu has them all. */
const maxBookmarks = 10;
/** The most recent items, which is also the most the server keeps to list. */
const maxRecent = 10;

/** Where people arrive: a greeting, a way to start, and ways back to what they use. */
export function HomePage() {
  const name = useAppSelector((s) => (s.session.phase === 'signedIn' ? s.session.user.name : ''));
  const time = useTimeOfDay();
  // Picked once a visit, so it stays while the page is open, unless the time of day changes.
  const [pick] = useState(() => Math.random());
  const choices = sayings[time];
  return (
    <>
      <div className="glint-home-backdrop">
        <Backdrop time={time} />
      </div>
      <Container size={1040} px={0} pb="xl">
        <Stack align="center" gap={6} pt={56} pb={148} ta="center">
          <Title order={1} fz={{ base: 30, sm: 40 }} lh={1.15}>
            {greeting(time, name)}
          </Title>
          <Text size="lg" className="glint-home-saying">
            {choices[Math.floor(pick * choices.length)]}
          </Text>
          <CreateChart />
        </Stack>
        <Stack gap={40}>
          <Bookmarks />
          <Recent />
        </Stack>
      </Container>
    </>
  );
}

/** The time of day now, which moves on while the page is open. */
function useTimeOfDay() {
  const [time, setTime] = useState(() => timeOfDay(new Date()));
  useEffect(() => {
    const timer = setInterval(() => setTime(timeOfDay(new Date())), 60_000);
    return () => clearInterval(timer);
  }, []);
  return time;
}

/** The page's main action. Viewers can't create anything, so don't have it. */
function CreateChart() {
  const navigate = useNavigate();
  const role = useRole();
  // A chart needs a database to query. Admins can add one from the Query page.
  const isAdmin = useIsAdmin();
  const { items } = useConnections();
  const blocked = !isAdmin && items !== null && items.length === 0;
  if (role === 'viewer') {
    return null;
  }
  return (
    <Tooltip label={noQueryableConnection} disabled={!blocked} multiline w={260}>
      {/* Blocked, it looks disabled but still takes the pointer, so the tooltip says why. */}
      <Button
        size="lg"
        radius="xl"
        mt="lg"
        leftSection={<ChartIcon size={20} />}
        data-disabled={blocked || undefined}
        aria-disabled={blocked}
        onClick={() => {
          if (!blocked) {
            void navigate('/query');
          }
        }}
      >
        Create a chart
      </Button>
    </Tooltip>
  );
}

function Bookmarks() {
  const dispatch = useAppDispatch();
  const store = useAppStore();
  const { items, error } = useAppSelector((s) => s.bookmarks);

  // The header loads them first. Later visits load them again, since names, and what the user can see, may have changed.
  useEffect(() => {
    if (store.getState().bookmarks.items !== null) {
      dispatch(bookmarksErrorDismissed());
      void dispatch(fetchBookmarks());
    }
  }, [store, dispatch]);

  const more = (items?.length ?? 0) > maxBookmarks;
  return (
    <Section
      title="Bookmarks"
      note={more && `The first ${maxBookmarks} of ${items!.length}. The rest are in Bookmarks, at the top.`}
    >
      {items !== null && error && (
        <Callout
          kind="error"
          mb="sm"
          withCloseButton
          closeButtonLabel="Dismiss"
          onClose={() => dispatch(bookmarksErrorDismissed())}
        >
          {error}
        </Callout>
      )}
      {items === null ? (
        error ? (
          <Failed
            what="Your bookmarks"
            message={error}
            onRetry={() => {
              dispatch(bookmarksErrorDismissed());
              void dispatch(fetchBookmarks());
            }}
          />
        ) : (
          <div className="glint-home-list glint-home-cards" role="status" aria-label="Loading bookmarks">
            {Array.from({ length: 5 }, (_, i) => (
              <Skeleton key={i} h={104} radius="md" />
            ))}
          </div>
        )
      ) : items.length === 0 ? (
        <Empty Icon={BookmarkIcon}>
          Bookmark a chart, dashboard, document, or folder with the bookmark icon beside its name, and it’s one click away here.
        </Empty>
      ) : (
        <BookmarkCards items={items} />
      )}
    </Section>
  );
}

/**
 * The first bookmarks, as cards. They can be dragged into another order, which
 * nothing points out: the header's menu has handles, which work from the
 * keyboard too.
 */
function BookmarkCards({ items }: { items: Bookmark[] }) {
  const { shown, dragging, listProps, itemProps } = useBookmarkDrag(items);
  return (
    <ul className="glint-home-list glint-home-cards" {...listProps}>
      {shown.slice(0, maxBookmarks).map((item) => {
        const key = bookmarkKey(item);
        const Icon = bookmarkIconOf(item);
        return (
          <li key={key} {...itemProps(key)} style={{ opacity: dragging === key ? 0.4 : 1 }}>
            <Paper
              component={Link}
              to={bookmarkPath(item)}
              draggable={false}
              withBorder
              radius="md"
              className="glint-lift glint-card glint-home-card"
              title={item.name}
            >
              <span className="glint-home-tile">
                <Icon size={18} />
              </span>
              <div>
                <Text size="sm" fw={500} lineClamp={2} style={{ overflowWrap: 'anywhere' }}>
                  {item.name}
                </Text>
                <Text size="xs" c="dimmed" truncate>
                  {item.folderName || (item.kind === 'folder' ? 'Folder' : '')}
                </Text>
              </div>
            </Paper>
          </li>
        );
      })}
    </ul>
  );
}

const everything = { kinds: [], createdBy: null };

/** What the user opened last, or, for someone new, what others changed last. */
function Recent() {
  const { found, current, retry } = useSearch('', everything);
  // Everyone's own folder counts as changed, and it isn't much of a start.
  const results = (found?.results ?? []).filter(({ kind }) => kind !== SearchKind.FOLDER).slice(0, maxRecent);
  return (
    <Section title={found?.heading ?? 'Recently opened'}>
      {found === null || (found.error && !current) ? (
        <Stack gap="xs" role="status" aria-label="Loading what was opened recently">
          {Array.from({ length: 3 }, (_, i) => (
            <Skeleton key={i} h={44} radius="md" />
          ))}
        </Stack>
      ) : found.error ? (
        <Failed what="What you opened recently" message={found.error} onRetry={retry} />
      ) : results.length === 0 ? (
        <Empty Icon={ChartIcon}>The charts, dashboards, and documents you open are listed here, to get back to them.</Empty>
      ) : (
        <Paper withBorder radius="md" p={6}>
          <ul
            className="glint-home-list glint-home-rows"
            style={{ '--glint-home-rows': Math.max(Math.ceil(results.length / 2), 1) } as CSSProperties}
          >
            {results.map((result) => {
              const look = kinds[result.kind as Kind];
              const Icon = look.iconOf(result.chartType);
              return (
                <li key={result.id}>
                  <Link to={`${look.path}/${result.id}`} className="glint-lift glint-home-row" title={result.name}>
                    <span className="glint-home-tile">
                      <Icon size={18} />
                    </span>
                    <div style={{ minWidth: 0 }}>
                      <Text size="sm" fw={500} truncate>
                        {result.name}
                      </Text>
                      <Text size="xs" c="dimmed" truncate>
                        {[look.label, result.folderPath.join(' › ')].filter(Boolean).join(' in ')}
                      </Text>
                    </div>
                  </Link>
                </li>
              );
            })}
          </ul>
        </Paper>
      )}
    </Section>
  );
}

function Section({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <Group justify="space-between" align="baseline" mb="sm" gap="xs">
        <Title order={2} size="h3">
          {title}
        </Title>
        {note && (
          <Text size="xs" c="dimmed">
            {note}
          </Text>
        )}
      </Group>
      {children}
    </section>
  );
}

function Empty({ Icon, children }: { Icon: ComponentType<{ size?: number }>; children: ReactNode }) {
  return (
    <Paper withBorder radius="md" p="lg" style={{ borderStyle: 'dashed' }}>
      <Group gap="md" wrap="nowrap" justify="center">
        <Text c="dimmed" style={{ display: 'flex' }}>
          <Icon size={24} />
        </Text>
        <Text size="sm" c="dimmed">
          {children}
        </Text>
      </Group>
    </Paper>
  );
}

function Failed({ what, message, onRetry }: { what: string; message: string; onRetry: () => void }) {
  return (
    <Callout kind="error" title={`${what} didn’t load`}>
      <Stack align="flex-start" gap="sm">
        {message}
        <Button size="xs" variant="default" onClick={onRetry}>
          Try again
        </Button>
      </Stack>
    </Callout>
  );
}
