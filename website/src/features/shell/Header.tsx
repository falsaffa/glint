import { AppShell, Group, Text, UnstyledButton } from '@mantine/core';
import { useWindowScroll } from '@mantine/hooks';
import { Link, useLocation } from 'react-router';

import { BookmarksMenu } from '../bookmarks/BookmarksMenu';
import type { CurrentUser } from '../session/sessionSlice';
import { UserMenu } from '../session/UserMenu';
import { NewMenu } from './NewMenu';

const pages = [
  { label: 'Browse', path: '/browse' },
  { label: 'Settings', path: '/settings', adminOnly: true },
];

/** Whether a page in the header is the one open. Saved charts and dashboards are found in Browse. */
function isOpen(path: string, pathname: string) {
  return (
    pathname.startsWith(path) ||
    (path === '/browse' && (pathname.startsWith('/charts/') || pathname.startsWith('/dashboards/')))
  );
}

/**
 * The bar across the top, in three parts: Glint's name, the pages in a
 * rounded track in the middle, and the user's own things on the right.
 * See docs/design-system/navigation.md.
 */
export function Header({ user }: { user: CurrentUser }) {
  const { pathname } = useLocation();
  const [scroll] = useWindowScroll();
  return (
    <AppShell.Header className="glint-header-root" data-scrolled={scroll.y > 0 || undefined}>
      <div className="glint-header">
        <UnstyledButton component={Link} to="/" style={{ justifySelf: 'start' }}>
          <Group gap={8} wrap="nowrap">
            <Mark />
            <Text component="span" fw={650} fz="lg" style={{ letterSpacing: '-0.011em' }}>
              Glint
            </Text>
          </Group>
        </UnstyledButton>

        <nav className="glint-nav" aria-label="Main">
          <BookmarksMenu />
          {pages
            .filter(({ adminOnly }) => !adminOnly || user.role === 'admin')
            .map(({ label, path }) => (
              <UnstyledButton
                key={path}
                component={Link}
                to={path}
                className="glint-nav-item"
                aria-current={isOpen(path, pathname) ? 'page' : undefined}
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
