import { AppShell, Group, UnstyledButton } from '@mantine/core';
import { useWindowScroll } from '@mantine/hooks';
import { Link, useLocation } from 'react-router';

import { Brand } from '../../design/brand';
import { BookmarksMenu } from '../bookmarks/BookmarksMenu';
import { NotificationsMenu } from '../notifications/NotificationsMenu';
import { SearchBox } from '../search/SearchBox';
import type { CurrentUser, UserRole } from '../session/sessionSlice';
import { UserMenu } from '../session/UserMenu';
import { NewMenu } from './NewMenu';

const pages: { label: string; path: string; for?: UserRole[] }[] = [
  { label: 'Browse', path: '/browse' },
  // Viewers can't query a connection, so they have no schemas to see.
  { label: 'Schema', path: '/schema', for: ['admin', 'editor'] },
  { label: 'Context', path: '/context' },
  { label: 'Settings', path: '/settings', for: ['admin'] },
];

/**
 * The bar across the top, in three parts: Glint's name, the pages in a
 * rounded track in the middle, and the user's own things on the right.
 * See docs/design-system/navigation.md.
 */
export function Header({ user }: { user: CurrentUser }) {
  const { pathname } = useLocation();
  const [scroll] = useWindowScroll();
  return (
    <AppShell.Header className="glint-header-root" withBorder={false} data-scrolled={scroll.y > 0 || undefined}>
      <div className="glint-header">
        <UnstyledButton component={Link} to="/" className="glint-brand glint-lift" aria-label="Glint">
          <Brand small />
        </UnstyledButton>

        <nav className="glint-nav glint-lift" aria-label="Main">
          <UnstyledButton
            component={Link}
            to="/"
            className="glint-nav-item glint-nav-home"
            aria-current={pathname === '/' ? 'page' : undefined}
          >
            Home
          </UnstyledButton>
          {pages
            .filter((page) => !page.for || page.for.includes(user.role))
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
          <SearchBox />
        </nav>

        <Group gap="sm" wrap="nowrap" justify="flex-end">
          {/* Viewers can't create anything. */}
          {user.role !== 'viewer' && <NewMenu />}
          <BookmarksMenu />
          <NotificationsMenu />
          <UserMenu user={user} />
        </Group>
      </div>
    </AppShell.Header>
  );
}
