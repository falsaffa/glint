import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  CopyButton,
  Group,
  Loader,
  Menu,
  Modal,
  Select,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
  Tooltip,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useEffect, useState, type FormEvent } from 'react';

import { settingsClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { useAppDispatch, useAppSelector } from '../../store';
import { roleToProto, type UserRole } from '../session/sessionSlice';
import { fetchUsers, type Account, type Invitation } from './usersSlice';

const roles: { value: UserRole; label: string }[] = [
  { value: 'admin', label: 'Admin' },
  { value: 'editor', label: 'Editor' },
  { value: 'viewer', label: 'Viewer' },
];

const roleHelp = 'Admins also manage Settings. Editors also create and change content. Viewers only view.';

function formatDate(ms: number | null) {
  return ms === null ? '' : new Date(ms).toLocaleDateString(undefined, { dateStyle: 'medium' });
}

function matches(search: string, ...fields: string[]) {
  const needle = search.trim().toLowerCase();
  return needle === '' || fields.some((field) => field.toLowerCase().includes(needle));
}

/** Settings › Users: everyone with an account, then invitations not yet used. */
export function UsersTab() {
  const dispatch = useAppDispatch();
  const state = useAppSelector((root) => root.users);
  const me = useAppSelector((root) => (root.session.phase === 'signedIn' ? root.session.user.id : ''));
  const [search, setSearch] = useState('');
  const [inviting, setInviting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void dispatch(fetchUsers());
  }, [dispatch]);

  async function act(action: () => Promise<unknown>, done?: string) {
    setBusy(true);
    setActionError(null);
    try {
      await action();
      if (done) {
        notifications.show({ message: done });
      }
    } catch (failure) {
      setActionError(errorMessage(failure));
    }
    await dispatch(fetchUsers());
    setBusy(false);
  }

  if (state.users === null) {
    return state.error ? (
      <Alert color="red" title="Can't load users">
        {state.error}
      </Alert>
    ) : (
      <Loader aria-label="Loading users" />
    );
  }

  const users = state.users.filter((u) => matches(search, u.name, u.email));
  const invitations = state.invitations.filter((i) => matches(search, i.name, i.email));

  return (
    <Stack maw={1000}>
      <Group justify="space-between">
        <TextInput
          placeholder="Search users"
          aria-label="Search users"
          value={search}
          onChange={(event) => setSearch(event.currentTarget.value)}
          w={280}
        />
        <Tooltip label="Set GLINT_POCKETID_API_KEY to invite people" disabled={state.invitationsConfigured}>
          <Button onClick={() => setInviting(true)} disabled={!state.invitationsConfigured}>
            Invite
          </Button>
        </Tooltip>
      </Group>
      {!state.invitationsConfigured && (
        <Alert color="yellow" title="Inviting isn't set up">
          Glint needs a PocketID API key, in GLINT_POCKETID_API_KEY, to set up the accounts of people it invites.
        </Alert>
      )}
      {state.invitationsConfigured && !state.emailConfigured && (
        <Alert color="blue" title="Email isn't set up">
          Glint can't email invitations, so copy each invitation's link and send it yourself. Set GLINT_EMAIL to send
          them.
        </Alert>
      )}
      {actionError && (
        <Alert color="red" title="Something went wrong" withCloseButton onClose={() => setActionError(null)}>
          {actionError}
        </Alert>
      )}

      <Table.ScrollContainer minWidth={700}>
        <Table verticalSpacing="sm" aria-label="Users">
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Name</Table.Th>
              <Table.Th>Email</Table.Th>
              <Table.Th>Role</Table.Th>
              <Table.Th>Last signed in</Table.Th>
              <Table.Th aria-label="Actions" />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {users.map((user) => (
              <UserRow
                key={user.id}
                user={user}
                isMe={user.id === me}
                busy={busy}
                onRole={(role) =>
                  void act(() => settingsClient.updateUser({ id: user.id, role: roleToProto(role) }))
                }
                onDeactivate={() =>
                  void act(() => settingsClient.deactivateUser({ id: user.id }), `${user.name || user.email} is deactivated`)
                }
                onReactivate={() =>
                  void act(() => settingsClient.reactivateUser({ id: user.id }), `${user.name || user.email} is reactivated`)
                }
              />
            ))}
            {users.length === 0 && (
              <Table.Tr>
                <Table.Td colSpan={5}>
                  <Text c="dimmed" size="sm">
                    No users match.
                  </Text>
                </Table.Td>
              </Table.Tr>
            )}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>

      {state.invitations.length > 0 && (
        <>
          <Title order={3} size="h4" mt="md">
            Invitations
          </Title>
          <Table.ScrollContainer minWidth={700}>
            <Table verticalSpacing="sm" aria-label="Invitations">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Name</Table.Th>
                  <Table.Th>Email</Table.Th>
                  <Table.Th>Role</Table.Th>
                  <Table.Th>Link</Table.Th>
                  <Table.Th aria-label="Actions" />
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {invitations.map((invitation) => (
                  <InvitationRow
                    key={invitation.id}
                    invitation={invitation}
                    emailConfigured={state.emailConfigured}
                    busy={busy}
                    act={act}
                  />
                ))}
                {invitations.length === 0 && (
                  <Table.Tr>
                    <Table.Td colSpan={5}>
                      <Text c="dimmed" size="sm">
                        No invitations match.
                      </Text>
                    </Table.Td>
                  </Table.Tr>
                )}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        </>
      )}

      <InviteDialog
        opened={inviting}
        emailConfigured={state.emailConfigured}
        onClose={() => {
          setInviting(false);
          void dispatch(fetchUsers());
        }}
      />
    </Stack>
  );
}

function RoleSelect({
  value,
  onChange,
  disabled,
  label,
}: {
  value: UserRole;
  onChange: (role: UserRole) => void;
  disabled?: boolean;
  label: string;
}) {
  return (
    <Select
      aria-label={label}
      data={roles}
      value={value}
      onChange={(next) => next && next !== value && onChange(next as UserRole)}
      allowDeselect={false}
      disabled={disabled}
      size="xs"
      w={110}
      comboboxProps={{ withinPortal: true }}
    />
  );
}

function UserRow({
  user,
  isMe,
  busy,
  onRole,
  onDeactivate,
  onReactivate,
}: {
  user: Account;
  isMe: boolean;
  busy: boolean;
  onRole: (role: UserRole) => void;
  onDeactivate: () => void;
  onReactivate: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const name = user.name || user.email;
  return (
    <Table.Tr c={user.deactivated ? 'dimmed' : undefined}>
      <Table.Td>
        <Group gap="xs" wrap="nowrap">
          <Text size="sm">{name}</Text>
          {isMe && (
            <Badge size="sm" variant="light">
              You
            </Badge>
          )}
          {user.deactivated && (
            <Badge size="sm" variant="light" color="gray">
              Deactivated
            </Badge>
          )}
        </Group>
      </Table.Td>
      <Table.Td>
        <Text size="sm">{user.email}</Text>
      </Table.Td>
      <Table.Td>
        <RoleSelect label={`Role of ${name}`} value={user.role} onChange={onRole} disabled={busy || user.deactivated} />
      </Table.Td>
      <Table.Td>
        <Text size="sm">{formatDate(user.lastSignInAt)}</Text>
      </Table.Td>
      <Table.Td>
        <Group justify="flex-end">
          <Menu position="bottom-end">
            <Menu.Target>
              <ActionIcon variant="subtle" color="gray" aria-label={`Actions for ${name}`} disabled={busy}>
                ⋯
              </ActionIcon>
            </Menu.Target>
            <Menu.Dropdown>
              {user.deactivated ? (
                <Menu.Item onClick={onReactivate}>Reactivate</Menu.Item>
              ) : (
                <Menu.Item color="red" onClick={() => setConfirming(true)}>
                  Deactivate…
                </Menu.Item>
              )}
            </Menu.Dropdown>
          </Menu>
        </Group>
        <Modal opened={confirming} onClose={() => setConfirming(false)} title={`Deactivate ${name}?`}>
          <Stack>
            <Text size="sm">
              {isMe ? 'You' : 'They'}&apos;ll be signed out everywhere, and can&apos;t sign in again until reactivated.
              Their charts, dashboards, and folders stay where they are.
            </Text>
            <Group justify="flex-end">
              <Button variant="default" onClick={() => setConfirming(false)}>
                Cancel
              </Button>
              <Button
                color="red"
                onClick={() => {
                  setConfirming(false);
                  onDeactivate();
                }}
              >
                Deactivate
              </Button>
            </Group>
          </Stack>
        </Modal>
      </Table.Td>
    </Table.Tr>
  );
}

function InvitationRow({
  invitation,
  emailConfigured,
  busy,
  act,
}: {
  invitation: Invitation;
  emailConfigured: boolean;
  busy: boolean;
  act: (action: () => Promise<unknown>, done?: string) => Promise<void>;
}) {
  const [confirm, setConfirm] = useState<'copy' | 'revoke' | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const name = invitation.name || invitation.email;

  async function makeLink() {
    setLinkError(null);
    try {
      const res = await settingsClient.createInvitationLink({ id: invitation.id });
      setLink(res.link);
    } catch (failure) {
      setLinkError(errorMessage(failure));
    }
  }

  return (
    <Table.Tr>
      <Table.Td>
        <Text size="sm">{invitation.name}</Text>
        {invitation.invitedBy && (
          <Text size="xs" c="dimmed">
            Invited by {invitation.invitedBy}
          </Text>
        )}
      </Table.Td>
      <Table.Td>
        <Text size="sm">{invitation.email}</Text>
      </Table.Td>
      <Table.Td>
        <RoleSelect
          label={`Role for ${name}`}
          value={invitation.role}
          disabled={busy}
          onChange={(role) =>
            void act(() => settingsClient.updateInvitation({ id: invitation.id, role: roleToProto(role) }))
          }
        />
      </Table.Td>
      <Table.Td>
        {invitation.expired ? (
          <Badge size="sm" variant="light" color="orange">
            Expired
          </Badge>
        ) : (
          <Text size="sm">Works until {formatDate(invitation.expiresAt)}</Text>
        )}
      </Table.Td>
      <Table.Td>
        <Group justify="flex-end">
          <Menu position="bottom-end">
            <Menu.Target>
              <ActionIcon variant="subtle" color="gray" aria-label={`Actions for the invitation to ${name}`} disabled={busy}>
                ⋯
              </ActionIcon>
            </Menu.Target>
            <Menu.Dropdown>
              <Tooltip label="Email isn't set up" disabled={emailConfigured} position="left">
                <div>
                  <Menu.Item
                    disabled={!emailConfigured}
                    onClick={() =>
                      void act(
                        () => settingsClient.resendInvitation({ id: invitation.id }),
                        `Sent a new invitation to ${invitation.email}`,
                      )
                    }
                  >
                    Resend
                  </Menu.Item>
                </div>
              </Tooltip>
              <Menu.Item onClick={() => setConfirm('copy')}>Copy link…</Menu.Item>
              <Menu.Divider />
              <Menu.Item color="red" onClick={() => setConfirm('revoke')}>
                Revoke…
              </Menu.Item>
            </Menu.Dropdown>
          </Menu>
        </Group>

        <Modal
          opened={confirm === 'copy'}
          onClose={() => {
            setConfirm(null);
            setLink(null);
            setLinkError(null);
            void act(() => Promise.resolve());
          }}
          title={`Link for ${name}`}
        >
          {link === null ? (
            <Stack>
              <Text size="sm">
                Glint keeps only a scrambled copy of each link, so it makes a new one. Links sent before will stop
                working.
              </Text>
              {linkError && <Alert color="red">{linkError}</Alert>}
              <Group justify="flex-end">
                <Button variant="default" onClick={() => setConfirm(null)}>
                  Cancel
                </Button>
                <Button onClick={() => void makeLink()}>Make a new link</Button>
              </Group>
            </Stack>
          ) : (
            <InvitationLink link={link} />
          )}
        </Modal>

        <Modal opened={confirm === 'revoke'} onClose={() => setConfirm(null)} title={`Revoke the invitation to ${name}?`}>
          <Stack>
            <Text size="sm">Its link will stop working.</Text>
            <Group justify="flex-end">
              <Button variant="default" onClick={() => setConfirm(null)}>
                Cancel
              </Button>
              <Button
                color="red"
                onClick={() => {
                  setConfirm(null);
                  void act(() => settingsClient.revokeInvitation({ id: invitation.id }), 'Invitation revoked');
                }}
              >
                Revoke
              </Button>
            </Group>
          </Stack>
        </Modal>
      </Table.Td>
    </Table.Tr>
  );
}

/** A link to send by hand, with a button that copies it. */
function InvitationLink({ link }: { link: string }) {
  return (
    <Stack gap="xs">
      <Group gap="xs" wrap="nowrap" align="flex-end">
        <TextInput label="Invitation link" value={link} readOnly flex={1} onFocus={(e) => e.currentTarget.select()} />
        <CopyButton value={link}>
          {({ copied, copy }) => (
            <Button variant={copied ? 'light' : 'filled'} onClick={copy} w={90}>
              {copied ? 'Copied' : 'Copy'}
            </Button>
          )}
        </CopyButton>
      </Group>
      <Text size="xs" c="dimmed">
        It works for 7 days, once.
      </Text>
    </Stack>
  );
}

function InviteDialog({
  opened,
  emailConfigured,
  onClose,
}: {
  opened: boolean;
  emailConfigured: boolean;
  onClose: () => void;
}) {
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [role, setRole] = useState<UserRole>('editor');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Set once the invitation is made but not emailed, so the admin sends the link.
  const [sent, setSent] = useState<{ link: string; reason: string } | null>(null);

  function close() {
    setName('');
    setAddress('');
    setRole('editor');
    setError(null);
    setSent(null);
    onClose();
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const res = await settingsClient.createInvitation({ name, email: address, role: roleToProto(role) });
      if (res.emailed) {
        notifications.show({ message: `Sent an invitation to ${address}` });
        close();
      } else {
        setSent({
          link: res.link,
          reason: res.emailError || "Email isn't set up, so send this link to them yourself.",
        });
      }
    } catch (failure) {
      setError(errorMessage(failure));
    }
    setSaving(false);
  }

  return (
    <Modal opened={opened} onClose={close} title={sent ? `${name} is invited` : 'Invite someone'}>
      {sent ? (
        <Stack>
          <Text size="sm">{sent.reason}</Text>
          <InvitationLink link={sent.link} />
          <Group justify="flex-end">
            <Button onClick={close}>Done</Button>
          </Group>
        </Stack>
      ) : (
        <form onSubmit={(event) => void submit(event)}>
          <Stack>
            <TextInput label="Name" value={name} onChange={(e) => setName(e.currentTarget.value)} required maxLength={100} />
            <TextInput
              label="Email"
              type="email"
              value={address}
              onChange={(e) => setAddress(e.currentTarget.value)}
              required
            />
            <Select
              label="Role"
              description={roleHelp}
              data={roles}
              value={role}
              onChange={(next) => next && setRole(next as UserRole)}
              allowDeselect={false}
            />
            {error && <Alert color="red">{error}</Alert>}
            <Group justify="flex-end">
              <Button variant="default" onClick={close}>
                Cancel
              </Button>
              <Button type="submit" loading={saving}>
                {emailConfigured ? 'Send invitation' : 'Invite'}
              </Button>
            </Group>
          </Stack>
        </form>
      )}
    </Modal>
  );
}
