import {
  ActionIcon,
  Anchor,
  Badge,
  Button,
  CopyButton,
  Group,
  Loader,
  Menu,
  Modal,
  MultiSelect,
  Select,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
  Tooltip,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useParams } from 'react-router';

import { identityProviderClient, settingsClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { Callout } from '../../components/Callout';
import { useAppDispatch, useAppSelector } from '../../store';
import { roleToProto, type UserRole } from '../session/sessionSlice';
import { fetchGroups, fetchUsers, type Account, type GroupRef, type Invitation } from './usersSlice';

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
  // The names of the identity providers, on or off, by issuer.
  const [providerNames, setProviderNames] = useState<ReadonlyMap<string, string>>(new Map());
  // The user the address names, such as from a notification.
  const { userId } = useParams();
  const { key: visit } = useLocation();
  const [visited, setVisited] = useState(visit);
  if (visit !== visited) {
    setVisited(visit);
    // A search could hide them.
    setSearch('');
  }

  useEffect(() => {
    // Each visit, since a notification may be about someone who has just joined.
    void dispatch(fetchUsers());
  }, [dispatch, visit]);

  useEffect(() => {
    void dispatch(fetchGroups());
    identityProviderClient.listIdentityProviders({}).then(
      (res) => setProviderNames(new Map(res.providers.map((p) => [p.issuer, p.name]))),
      () => {},
    );
  }, [dispatch]);

  // Groups people can be put in: all but Everyone, which has every user.
  const groupOptions = (state.groups ?? []).filter((g) => !g.everyone).map((g) => ({ value: g.id, label: g.name }));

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
      <Callout kind="error" title="Can't load users">
        {state.error}
      </Callout>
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
        <Button onClick={() => setInviting(true)}>Invite</Button>
      </Group>
      {!state.emailConfigured && (
        <Callout kind="info" title="Email isn't set up">
          Glint can't email invitations, so copy each invitation's link and send it yourself. To have Glint send them,{' '}
          <Anchor component={Link} to="/settings/email" inherit>
            set up email
          </Anchor>
          .
        </Callout>
      )}
      {actionError && (
        <Callout kind="error" title="Something went wrong" withCloseButton onClose={() => setActionError(null)}>
          {actionError}
        </Callout>
      )}

      <Table.ScrollContainer minWidth={700}>
        <Table verticalSpacing="sm" aria-label="Users">
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Name</Table.Th>
              <Table.Th>Email</Table.Th>
              <Table.Th>Role</Table.Th>
              <Table.Th>Groups</Table.Th>
              <Table.Th>Signs in with</Table.Th>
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
                // Another visit to the same user points them out again.
                pointedOut={user.id === userId ? visit : null}
                busy={busy}
                providerNames={providerNames}
                emailConfigured={state.emailConfigured}
                groupOptions={groupOptions}
                onGroups={(groupIds) => act(() => settingsClient.setUserGroups({ userId: user.id, groupIds }))}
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
                <Table.Td colSpan={7}>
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
                  <Table.Th>Groups</Table.Th>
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
                    groupOptions={groupOptions}
                  />
                ))}
                {invitations.length === 0 && (
                  <Table.Tr>
                    <Table.Td colSpan={6}>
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
        groupOptions={groupOptions}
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

type GroupOption = { value: string; label: string };

function GroupNames({ groups }: { groups: GroupRef[] }) {
  return groups.length ? (
    <Text size="sm">{groups.map((g) => g.name).join(', ')}</Text>
  ) : (
    <Text size="sm" c="dimmed">
      None
    </Text>
  );
}

/** Chooses groups for someone. Everyone isn't offered: every user is in it already. */
function GroupsDialog({
  opened,
  title,
  initial,
  options,
  onClose,
  onSave,
}: {
  opened: boolean;
  title: string;
  initial: string[];
  options: GroupOption[];
  onClose: () => void;
  onSave: (groupIds: string[]) => Promise<void>;
}) {
  const [chosen, setChosen] = useState(initial);
  return (
    <Modal opened={opened} onClose={onClose} title={title}>
      <Stack>
        <MultiSelect
          label="Groups"
          description="Everyone is in the Everyone group as well."
          data={options}
          value={chosen}
          onChange={setChosen}
          searchable
          placeholder={options.length ? 'Choose groups' : 'There are no groups yet'}
          disabled={options.length === 0}
          comboboxProps={{ withinPortal: true }}
        />
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={() => {
              onClose();
              void onSave(chosen);
            }}
          >
            Save
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

/** How someone signs in, such as "2 passkeys · Acme SSO". */
function waysIn(user: Account, providerNames: ReadonlyMap<string, string>) {
  const ways = [];
  if (user.passkeys > 0) {
    ways.push(user.passkeys === 1 ? '1 passkey' : `${user.passkeys} passkeys`);
  }
  for (const issuer of user.identityIssuers) {
    ways.push(providerNames.get(issuer) ?? 'Identity provider');
  }
  return ways.length > 0 ? ways.join(' · ') : 'Nothing yet';
}

function UserRow({
  user,
  isMe,
  pointedOut,
  busy,
  providerNames,
  emailConfigured,
  groupOptions,
  onRole,
  onGroups,
  onDeactivate,
  onReactivate,
}: {
  user: Account;
  isMe: boolean;
  /** Set for the user the address names, to a key for each visit to it. */
  pointedOut: string | null;
  busy: boolean;
  providerNames: ReadonlyMap<string, string>;
  emailConfigured: boolean;
  groupOptions: GroupOption[];
  onRole: (role: UserRole) => void;
  onGroups: (groupIds: string[]) => Promise<void>;
  onDeactivate: () => void;
  onReactivate: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [choosingGroups, setChoosingGroups] = useState(false);
  const [linking, setLinking] = useState(false);
  const name = user.name || user.email;
  const row = useRef<HTMLTableRowElement>(null);
  useEffect(() => {
    if (pointedOut !== null) {
      row.current?.scrollIntoView({ block: 'center' });
    }
  }, [pointedOut]);
  return (
    <Table.Tr
      ref={row}
      c={user.deactivated ? 'dimmed' : undefined}
      bg={pointedOut === null ? undefined : 'var(--mantine-primary-color-light)'}
      aria-current={pointedOut !== null || undefined}
    >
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
        {user.managedBy.length > 0 && (
          <Text size="xs" c="dimmed">
            Managed by {user.managedBy.join(' and ')}
          </Text>
        )}
      </Table.Td>
      <Table.Td>
        <Text size="sm">{user.email}</Text>
      </Table.Td>
      <Table.Td>
        <RoleSelect label={`Role of ${name}`} value={user.role} onChange={onRole} disabled={busy || user.deactivated} />
      </Table.Td>
      <Table.Td>
        <GroupNames groups={user.groups} />
      </Table.Td>
      <Table.Td>
        <Text size="sm">{waysIn(user, providerNames)}</Text>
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
              <Menu.Item onClick={() => setChoosingGroups(true)}>Change groups…</Menu.Item>
              <Menu.Item onClick={() => setLinking(true)} disabled={user.deactivated}>
                Make a sign-in link…
              </Menu.Item>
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
        {linking && (
          <SignInLinkDialog user={user} isMe={isMe} emailConfigured={emailConfigured} onClose={() => setLinking(false)} />
        )}
        <GroupsDialog
          key={String(choosingGroups)}
          opened={choosingGroups}
          title={`Groups for ${name}`}
          initial={user.groups.map((g) => g.id)}
          options={groupOptions}
          onClose={() => setChoosingGroups(false)}
          onSave={onGroups}
        />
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

/** Makes a link that lets someone add a way in, such as after losing a passkey. */
function SignInLinkDialog({
  user,
  isMe,
  emailConfigured,
  onClose,
}: {
  user: Account;
  isMe: boolean;
  emailConfigured: boolean;
  onClose: () => void;
}) {
  const [made, setMade] = useState<{ link: string; emailed: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [making, setMaking] = useState(false);
  const name = user.name || user.email;

  async function make() {
    setMaking(true);
    setError(null);
    try {
      const res = await settingsClient.createSignInLink({ userId: user.id });
      setMade({ link: res.link, emailed: res.emailed });
    } catch (failure) {
      setError(errorMessage(failure));
    }
    setMaking(false);
  }

  return (
    <Modal opened onClose={onClose} title={`Sign-in link for ${name}`}>
      {made === null ? (
        <Stack>
          <Text size="sm">
            It lets {isMe ? 'you' : name} add a passkey, or link an account, for example after losing a passkey.{' '}
            {isMe ? 'Your' : 'Their'} other ways to sign in keep working. It works once, for 24 hours, and replaces any
            link made for {isMe ? 'you' : 'them'} before.
          </Text>
          <Text size="sm">
            {emailConfigured
              ? `Glint emails it to ${user.email}, and says that you made it.`
              : "Email isn't set up, so send it yourself."}
          </Text>
          {error && <Callout kind="error">{error}</Callout>}
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              Cancel
            </Button>
            <Button onClick={() => void make()} loading={making}>
              Make the link
            </Button>
          </Group>
        </Stack>
      ) : (
        <Stack>
          {made.emailed && <Text size="sm">Glint emailed it to {user.email}. You can also send it yourself.</Text>}
          <LinkToCopy label="Sign-in link" link={made.link} note="It works once, for 24 hours." />
        </Stack>
      )}
    </Modal>
  );
}

function InvitationRow({
  invitation,
  emailConfigured,
  busy,
  act,
  groupOptions,
}: {
  invitation: Invitation;
  emailConfigured: boolean;
  busy: boolean;
  act: (action: () => Promise<unknown>, done?: string) => Promise<void>;
  groupOptions: GroupOption[];
}) {
  const [confirm, setConfirm] = useState<'copy' | 'revoke' | 'groups' | null>(null);
  const groupIds = invitation.groups.map((g) => g.id);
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
            void act(() => settingsClient.updateInvitation({ id: invitation.id, role: roleToProto(role), groupIds }))
          }
        />
      </Table.Td>
      <Table.Td>
        <GroupNames groups={invitation.groups} />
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
              <Menu.Item onClick={() => setConfirm('groups')}>Change groups…</Menu.Item>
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
              {linkError && <Callout kind="error">{linkError}</Callout>}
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

        <GroupsDialog
          key={String(confirm === 'groups')}
          opened={confirm === 'groups'}
          title={`Groups for ${name}`}
          initial={groupIds}
          options={groupOptions}
          onClose={() => setConfirm(null)}
          onSave={(chosen) =>
            act(() =>
              settingsClient.updateInvitation({ id: invitation.id, role: roleToProto(invitation.role), groupIds: chosen }),
            )
          }
        />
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

/** An invitation's link to send by hand, with a button that copies it. */
function InvitationLink({ link }: { link: string }) {
  return <LinkToCopy label="Invitation link" link={link} note="It works for 7 days, once." />;
}

/** A link to send by hand, with a button that copies it. */
function LinkToCopy({ label, link, note }: { label: string; link: string; note: string }) {
  return (
    <Stack gap="xs">
      <Group gap="xs" wrap="nowrap" align="flex-end">
        <TextInput label={label} value={link} readOnly flex={1} onFocus={(e) => e.currentTarget.select()} />
        <CopyButton value={link}>
          {({ copied, copy }) => (
            <Button variant={copied ? 'light' : 'filled'} onClick={copy} w={90}>
              {copied ? 'Copied' : 'Copy'}
            </Button>
          )}
        </CopyButton>
      </Group>
      <Text size="xs" c="dimmed">
        {note}
      </Text>
    </Stack>
  );
}

function InviteDialog({
  opened,
  emailConfigured,
  groupOptions,
  onClose,
}: {
  opened: boolean;
  emailConfigured: boolean;
  groupOptions: GroupOption[];
  onClose: () => void;
}) {
  const [groupIds, setGroupIds] = useState<string[]>([]);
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
    setGroupIds([]);
    setError(null);
    setSent(null);
    onClose();
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const res = await settingsClient.createInvitation({
        name,
        email: address,
        role: roleToProto(role),
        groupIds,
      });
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
            {groupOptions.length > 0 && (
              <MultiSelect
                label="Groups"
                description="Optional. Everyone is in the Everyone group as well."
                data={groupOptions}
                value={groupIds}
                onChange={setGroupIds}
                searchable
                comboboxProps={{ withinPortal: true }}
              />
            )}
            {error && <Callout kind="error">{error}</Callout>}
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
