import { AppShell, Button, Center, Loader, Stack } from '@mantine/core';
import { lazy, Suspense, useEffect, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router';

import { ChartColorsProvider } from './charts/ChartColorsProvider';
import { Callout } from './components/Callout';
import { AccountPage } from './features/account/AccountPage';
import { AttachedPage } from './features/context/AttachedPage';
import { ContextEntryPage } from './features/context/ContextEntryPage';
import { ContextFormPage } from './features/context/ContextFormPage';
import { ContextPage } from './features/context/ContextPage';
import { SuggestionPage } from './features/context/SuggestionPage';
import { DashboardChartPage } from './features/dashboards/DashboardChartPage';
import { DashboardPage } from './features/dashboards/DashboardPage';
import { DocumentChartPage } from './features/documents/DocumentChartPage';
import { DocumentPage } from './features/documents/DocumentPage';
import { BrowsePage } from './features/folders/BrowsePage';
import { HomePage } from './features/home/HomePage';
import { QueryPage, SavedChartPage, ShownChartPage } from './features/query/QueryPage';
import { fetchChartColors } from './features/session/chartColorsSlice';
import { fetchCurrentUser } from './features/session/sessionSlice';
import { Header } from './features/shell/Header';
import { InvitePage, SetupPage, SignInLinkPage } from './features/session/LinkPages';
import { SchemaPage } from './features/schema/SchemaPage';
import { SignInPage, takeReturnPath } from './features/session/SignInPage';
import { AuthorizePage } from './features/apps/AuthorizePage';
import { SettingsPage } from './features/settings/SettingsPage';
import { useAppDispatch, useAppSelector } from './store';

const ChartGallery = lazy(() => import('./features/playground/ChartGallery'));
const ChartPlayground = lazy(() => import('./features/playground/ChartPlayground'));
const DesignPlayground = lazy(() => import('./features/playground/DesignPlayground'));

export function App() {
  return (
    <Routes>
      {/* Public: these pages work without a session, so they must never call the API. */}
      <Route
        path="/playground/charts"
        element={
          <Suspense fallback={<Loading />}>
            <ChartGallery />
          </Suspense>
        }
      />
      <Route
        path="/playground/charts/:exampleId"
        element={
          <Suspense fallback={<Loading />}>
            <ChartPlayground />
          </Suspense>
        }
      />
      <Route
        path="/playground/design"
        element={
          <Suspense fallback={<Loading />}>
            <DesignPlayground />
          </Suspense>
        }
      />
      {/* Work without a session, and call only /auth/, never the API. */}
      <Route path="/setup/:token" element={<SetupPage />} />
      <Route path="/sign-in-link/:token" element={<SignInLinkPage />} />
      {/* Also a link mangled in copying, such as one that ran on into the text after it. */}
      <Route path="/invite/*" element={<InvitePage />} />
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
  const session = useAppSelector((state) => state.session);
  const colorsSettled = useAppSelector((state) => state.chartColors.settled);
  const { pathname } = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    void dispatch(fetchCurrentUser());
    void dispatch(fetchChartColors());
  }, [dispatch]);

  // Back from signing in with the provider, which always returns to /.
  const signedIn = session.phase === 'signedIn';
  useEffect(() => {
    // Only once signed in: reading the path forgets it.
    const back = signedIn ? takeReturnPath() : null;
    if (back) {
      void navigate(back, { replace: true });
    }
  }, [signedIn, navigate]);

  if (session.phase === 'loading' || (session.phase === 'signedIn' && !colorsSettled)) {
    return <Loading />;
  }
  if (session.phase === 'failed') {
    return (
      <Center mih="100vh" p="md">
        <Callout kind="error" title="Can't reach the Glint server">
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
        </Callout>
      </Center>
    );
  }
  if (session.phase === 'signedOut') {
    return <SignInPage />;
  }
  // An AI app asking for access gets a page of its own, without the rest of Glint.
  if (pathname === '/apps/authorize') {
    return <AuthorizePage />;
  }

  return (
    <AppShell header={{ height: 60 }} padding="md">
      <Header user={session.user} />
      <AppShell.Main>
        {session.signOutFailed && (
          <Callout kind="error" title="You're still signed in" mb="md">
            Signing out didn't work. Try again.
          </Callout>
        )}
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/browse/:folderId?" element={<BrowsePage />} />
          <Route path="/schema/:connectionId?" element={<SchemaPage />} />
          <Route path="/query/:connectionId?" element={<QueryPage />} />
          <Route path="/charts/:chartId" element={<SavedChartPage />} />
          {/* Links that AI apps give people, to charts that aren't saved. */}
          <Route path="/shown/:shownId" element={<ShownChartPage />} />
          <Route path="/dashboards/:dashboardId" element={<DashboardPage />} />
          <Route path="/dashboards/:dashboardId/charts/:chartId" element={<DashboardChartPage />} />
          <Route path="/documents/:documentId" element={<DocumentPage />} />
          <Route path="/documents/:documentId/charts/:chartId" element={<DocumentChartPage />} />
          <Route path="/context" element={<ContextPage />} />
          <Route path="/context/new" element={<ContextFormPage />} />
          <Route path="/context/suggestions/:suggestionId" element={<SuggestionPage />} />
          <Route path="/context/suggestions/:suggestionId/edit" element={<ContextFormPage />} />
          <Route path="/context/suggestions/:suggestionId/attached/:attachmentId" element={<AttachedPage />} />
          <Route path="/context/:entryId" element={<ContextEntryPage />} />
          <Route path="/context/:entryId/edit" element={<ContextFormPage />} />
          <Route path="/context/:entryId/attached/:attachmentId" element={<AttachedPage />} />
          <Route path="/settings/*" element={<SettingsPage />} />
          <Route path="/account" element={<AccountPage />} />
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
