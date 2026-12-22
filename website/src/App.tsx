import { Alert, Anchor, AppShell, Button, Center, Group, Loader, Stack, Title } from '@mantine/core';
import { lazy, Suspense, useEffect, type ReactNode } from 'react';
import { Link, Navigate, Route, Routes, useLocation } from 'react-router';

import { ChartColorsProvider } from './charts/ChartColorsProvider';
import { BookmarksMenu } from './features/bookmarks/BookmarksMenu';
import { DashboardChartPage } from './features/dashboards/DashboardChartPage';
import { DashboardPage } from './features/dashboards/DashboardPage';
import { BrowsePage } from './features/folders/BrowsePage';
import { HomePage } from './features/home/HomePage';
import { QueryPage, SavedChartPage } from './features/query/QueryPage';
import { fetchChartColors } from './features/session/chartColorsSlice';
import { fetchCurrentUser } from './features/session/sessionSlice';
import { NewMenu } from './features/shell/NewMenu';
import { SignInPage } from './features/session/SignInPage';
import { UserMenu } from './features/session/UserMenu';
import { SettingsPage } from './features/settings/SettingsPage';
import { useAppDispatch, useAppSelector } from './store';

const ChartPlayground = lazy(() => import('./features/playground/ChartPlayground'));
const DesignPlayground = lazy(() => import('./features/playground/DesignPlayground'));

const navigation = [
  { label: 'Browse', path: '/browse' },
  { label: 'Settings', path: '/settings', adminOnly: true },
];

export function App() {
  return (
    <Routes>
      {/* Public: this page works without a session, so it must never call the API. */}
      <Route
        path="/playground/charts"
        element={
          <Suspense fallback={<Loading />}>
            <ChartPlayground />
          </Suspense>
        }
      />
      {/* Public too, and for the same reason never calls the API. */}
      <Route
        path="/playground/design"
        element={
          <Suspense fallback={<Loading />}>
            <DesignPlayground />
          </Suspense>
        }
      />
      <Route
        path="*"
        element={
          <OrganizationColors>
            <SignedInApp />
          </OrganizationColors>
        }
      />
    </Routes>
  );
}

/** Draws every chart in the organization's colors, unless it sets its own. */
function OrganizationColors({ children }: { children: ReactNode }) {
  const colors = useAppSelector((state) => state.chartColors.colors);
  return <ChartColorsProvider colors={colors}>{children}</ChartColorsProvider>;
}

function Loading() {
  return (
    <Center mih="100vh">
      <Loader aria-label="Loading Glint" />
    </Center>
  );
}

function SignedInApp() {
  const dispatch = useAppDispatch();
  const { pathname } = useLocation();
  const session = useAppSelector((state) => state.session);
  const colorsSettled = useAppSelector((state) => state.chartColors.settled);

  useEffect(() => {
    void dispatch(fetchCurrentUser());
    void dispatch(fetchChartColors());
  }, [dispatch]);

  if (session.phase === 'loading' || (session.phase === 'signedIn' && !colorsSettled)) {
    return <Loading />;
  }
  if (session.phase === 'failed') {
    return (
      <Center mih="100vh" p="md">
        <Alert color="red" title="Can't reach the Glint server">
          <Stack align="flex-start">
            Check that the server is running, then try again.
            <Button size="xs" 
              onClick={() => {
                void dispatch(fetchCurrentUser());
                void dispatch(fetchChartColors());
              }}
            >
              Try again
            </Button>
          </Stack>
        </Alert>
      </Center>
    );
  }
  if (session.phase === 'signedOut') {
    return <SignInPage />;
  }

  return (
    <AppShell header={{ height: 56 }} padding="md">
      <AppShell.Header>
        <Group h="100%" px="md" justify="space-between">
          <Group>
            <Anchor component={Link} to="/" underline="never" c="inherit">
              <Title order={1} size="h3">
                Glint
              </Title>
            </Anchor>
            <Group component="nav" gap={4} aria-label="Main">
              <BookmarksMenu />
              {navigation
                .filter(({ adminOnly }) => !adminOnly || session.user.role === 'admin')
                .map(({ label, path }) => {
                // Saved charts and dashboards are found in Browse.
                const active =
                  pathname.startsWith(path) ||
                  (path === '/browse' && (pathname.startsWith('/charts/') || pathname.startsWith('/dashboards/')));
                return (
                  <Button
                    key={path}
                    component={Link}
                    to={path}
                    size="compact-md"
                    variant={active ? 'light' : 'subtle'}
                    color={active ? undefined : 'gray'}
                    aria-current={active ? 'page' : undefined}
                  >
                    {label}
                  </Button>
                );
              })}
            </Group>
          </Group>
          <Group gap="sm" wrap="nowrap">
            {/* Viewers can't create anything. */}
            {session.user.role !== 'viewer' && <NewMenu />}
            <UserMenu user={session.user} />
          </Group>
        </Group>
      </AppShell.Header>
      <AppShell.Main>
        {session.signOutFailed && (
          <Alert color="red" title="You're still signed in" mb="md">
            Signing out didn't work. Try again.
          </Alert>
        )}
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/browse/:folderId?" element={<BrowsePage />} />
          <Route path="/query/:connectionId?" element={<QueryPage />} />
          <Route path="/charts/:chartId" element={<SavedChartPage />} />
          <Route path="/dashboards/:dashboardId" element={<DashboardPage />} />
          <Route path="/dashboards/:dashboardId/charts/:chartId" element={<DashboardChartPage />} />
          <Route path="/settings/*" element={<SettingsPage />} />
          {/* Connections and Status moved into Settings. */}
          <Route path="/connections/*" element={<MovedToSettings tab="connections" />} />
          <Route path="/status" element={<Navigate to="/settings/status" replace />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </AppShell.Main>
    </AppShell>
  );
}

/** Sends an old address on to the same page in Settings. */
function MovedToSettings({ tab }: { tab: string }) {
  const { pathname } = useLocation();
  return <Navigate to={`/settings/${tab}${pathname.slice(`/${tab}`.length)}`} replace />;
}
