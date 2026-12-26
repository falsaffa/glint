import { Stack, Tabs, Title } from '@mantine/core';
import { Navigate, Route, Routes, useNavigate, useParams } from 'react-router';

import { Callout } from '../../components/Callout';
import { AuditLogTab } from '../audit/AuditLogTab';
import { ConnectionFormPage } from '../connections/ConnectionFormPage';
import { ConnectionsPage } from '../connections/ConnectionsPage';
import { useIsAdmin } from '../session/useIsAdmin';
import { StatusCard } from '../status/StatusCard';
import { AITab } from './AITab';
import { SignInTab } from './SignInTab';
import { ChartsTab } from './ChartsTab';
import { ContentTab } from './ContentTab';
import { EmailTab } from './EmailTab';
import { GeneralTab } from './GeneralTab';
import { GroupsTab } from './GroupsTab';
import { UsersTab } from './UsersTab';

const tabs = [
  { value: 'general', label: 'General' },
  { value: 'users', label: 'Users' },
  { value: 'groups', label: 'Groups' },
  { value: 'sign-in', label: 'Sign-in' },
  { value: 'email', label: 'Email' },
  { value: 'connections', label: 'Connections' },
  { value: 'content', label: 'Content' },
  { value: 'charts', label: 'Charts' },
  { value: 'ai', label: 'AI' },
  { value: 'audit-log', label: 'Audit log' },
  { value: 'status', label: 'Status' },
];

/** Settings, for admins: Glint's settings, users, groups, sign-in, email, connections, all content, chart colors, AI apps, the audit log, and status. */
export function SettingsPage() {
  const isAdmin = useIsAdmin();
  const navigate = useNavigate();
  const tab = useParams()['*']?.split('/')[0] ?? '';

  if (!isAdmin) {
    return (
      <Callout kind="info" title="Settings are for admins" maw={560}>
        Ask an admin if you need something changed.
      </Callout>
    );
  }
  if (!tabs.some((t) => t.value === tab)) {
    return <Navigate to="/settings/general" replace />;
  }
  return (
    <Stack>
      <Title order={2}>Settings</Title>
      <Tabs value={tab} onChange={(value) => value && void navigate(`/settings/${value}`)} keepMounted={false}>
        <Tabs.List>
          {tabs.map((t) => (
            <Tabs.Tab key={t.value} value={t.value}>
              {t.label}
            </Tabs.Tab>
          ))}
        </Tabs.List>
        <Tabs.Panel value="general" pt="md">
          <GeneralTab />
        </Tabs.Panel>
        <Tabs.Panel value="users" pt="md">
          <Routes>
            {/* With a user, their row is pointed out, such as from a notification. */}
            <Route path="users/:userId?" element={<UsersTab />} />
          </Routes>
        </Tabs.Panel>
        <Tabs.Panel value="groups" pt="md">
          <Routes>
            <Route path="groups/:groupId?" element={<GroupsTab />} />
          </Routes>
        </Tabs.Panel>
        <Tabs.Panel value="sign-in" pt="md">
          <SignInTab />
        </Tabs.Panel>
        <Tabs.Panel value="email" pt="md">
          <EmailTab />
        </Tabs.Panel>
        <Tabs.Panel value="connections" pt="md">
          <Routes>
            <Route path="connections" element={<ConnectionsPage />} />
            <Route path="connections/new" element={<ConnectionFormPage key="new" />} />
            <Route path="connections/:connectionId" element={<ConnectionFormPage key="edit" />} />
          </Routes>
        </Tabs.Panel>
        <Tabs.Panel value="content" pt="md">
          <ContentTab />
        </Tabs.Panel>
        <Tabs.Panel value="charts" pt="md">
          <ChartsTab />
        </Tabs.Panel>
        <Tabs.Panel value="ai" pt="md">
          <AITab />
        </Tabs.Panel>
        <Tabs.Panel value="audit-log" pt="md">
          <AuditLogTab />
        </Tabs.Panel>
        <Tabs.Panel value="status" pt="md">
          <StatusCard />
        </Tabs.Panel>
      </Tabs>
    </Stack>
  );
}
