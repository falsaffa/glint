import { AppShell, Group, Text, UnstyledButton, VisuallyHidden } from '@mantine/core';
import { useWindowScroll } from '@mantine/hooks';
import { Link, useLocation } from 'react-router';

import { chartIconOf } from '../../components/chartIcons';
import { DashboardIcon } from '../../components/icons';
import { useAppSelector } from '../../store';
import { BookmarksMenu } from '../bookmarks/BookmarksMenu';
import type { CurrentUser } from '../session/sessionSlice';
import { UserMenu } from '../session/UserMenu';
import { NewMenu } from './NewMenu';

const pages = [
  { label: 'Browse', path: '/browse' },
  { label: 'Settings', path: '/settings', adminOnly: true },
];

/**
 * The chart or dashboard that's open, to show beside the pages, since it isn't
 * one of them. Null anywhere else, and until its name is known.
 */
function useOpenItem(pathname: string) {
  const query = useAppSelector((state) => state.query);
  const dashboard = useAppSelector((state) => state.dashboard);
  const chartType = query.chart?.config.type ?? query.saved?.draft.config.type;
  const chart = (name: string) => ({ kind: 'Chart', name, Icon: chartIconOf(chartType) });
  if (/^\/dashboards\/[^/]+\/charts\//.test(pathname) || pathname.startsWith('/query')) {
    return chart(query.name || 'New chart');
  }
  if (pathname.startsWith('/charts/')) {
    const name = query.name || query.saved?.name;
    return name ? chart(name) : null;
  }
  if (pathname.startsWith('/dashboards/')) {
    const name = dashboard.draft?.name || dashboard.saved?.name;
    return name ? { kind: 'Dashboard', name, Icon: DashboardIcon } : null;
  }
  return null;
}

/**
 * The bar across the top, in three parts: Glint's name, the pages in a
 * rounded track in the middle, and the user's own things on the right.
 * See docs/design-system/navigation.md.
 */
export function Header({ user }: { user: CurrentUser }) {
  const { pathname } = useLocation();
  const [scroll] = useWindowScroll();
  const open = useOpenItem(pathname);
  return (
    <AppShell.Header className="glint-header-root" data-scrolled={scroll.y > 0 || undefined}>
      <div className="glint-header">
        <div className="glint-header-start">
          <UnstyledButton component={Link} to="/">
            <Group gap={8} wrap="nowrap">
              <Mark />
              <Text component="span" fw={650} fz="lg" style={{ letterSpacing: '-0.011em' }}>
                Glint
              </Text>
            </Group>
          </UnstyledButton>
          {/* Where you are, when it isn't one of the pages. */}
          {open && (
            <div className="glint-place">
              <open.Icon />
              <span className="glint-place-name">
                <VisuallyHidden>{open.kind}: </VisuallyHidden>
                {open.name}
              </span>
            </div>
          )}
        </div>

        <nav className="glint-nav glint-lift" aria-label="Main">
          <BookmarksMenu />
          {pages
            .filter(({ adminOnly }) => !adminOnly || user.role === 'admin')
            .map(({ label, path }) => (
              <UnstyledButton
                key={path}
                component={Link}
                to={path}
                className="glint-nav-item"
                aria-current={pathname.startsWith(path) ? 'page' : undefined}
              >
                {label}
              </UnstyledButton>
            ))}
        </nav>

        <Group gap="sm" wrap="nowrap" justify="flex-end">
          {/* Viewers can't create anything. */}
          {user.role !== 'viewer' && <NewMenu />}
          <UserMenu user={user} />
        </Group>
      </div>
    </AppShell.Header>
  );
}

/** Glint's mark: a glint of light, a four-pointed star, on its own color. */
function Mark() {
  return (
    <svg width={24} height={24} viewBox="0 0 24 24" aria-hidden>
      <rect width={24} height={24} rx={7} fill="var(--mantine-primary-color-filled)" />
      <path d="M12 4.5c.5 4 3.5 7 7.5 7.5-4 .5-7 3.5-7.5 7.5-.5-4-3.5-7-7.5-7.5 4-.5 7-3.5 7.5-7.5z" fill="white" />
    </svg>
  );
}
