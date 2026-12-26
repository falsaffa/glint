import {
  ActionIcon,
  Anchor,
  Button,
  Group as Row,
  Loader,
  Menu,
  Modal,
  MultiSelect,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';

import { settingsClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { Callout } from '../../components/Callout';
import { useAppDispatch, useAppSelector } from '../../store';
import { fetchGroups, fetchUsers, toAccount, toGroup, type Account, type Group } from './usersSlice';

/** Settings › Groups: the list of groups, or one group's members. */
export function GroupsTab() {
  const { groupId } = useParams();
  return groupId ? <GroupPage key={groupId} groupId={groupId} /> : <GroupList />;
}

function memberCount(count: number) {
  return count === 1 ? '1 member' : `${count} members`;
}

function GroupList() {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const { groups, groupsError } = useAppSelector((root) => root.users);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    void dispatch(fetchGroups());
  }, [dispatch]);

  if (groups === null) {
    return groupsError ? <Callout kind="error">{groupsError}</Callout> : <Loader aria-label="Loading groups" />;
  }
  return (
    <Stack maw={720}>
      <Row justify="space-between">
        <Text size="sm" c="dimmed">
          Folders and connections can be shared with groups as well as with people.
        </Text>
        <Button onClick={() => setCreating(true)}>New group</Button>
      </Row>
      <Table verticalSpacing="sm" aria-label="Groups">
        <Table.Thead>
          <Table.Tr>
            <Table.Th>Name</Table.Th>
            <Table.Th>Members</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {groups.map((group) => (
            <Table.Tr key={group.id}>
              <Table.Td>
                <Anchor component={Link} to={`/settings/groups/${group.id}`} size="sm">
                  {group.name}
                </Anchor>
                {group.everyone && (
                  <Text size="xs" c="dimmed">
                    Built in: every user is in it
                  </Text>
                )}
              </Table.Td>
              <Table.Td>
                <Text size="sm">{memberCount(group.memberCount)}</Text>
              </Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
      <NameDialog
        key={String(creating)}
        opened={creating}
        title="New group"
        action="Create group"
        initial=""
        onClose={() => setCreating(false)}
        onSave={async (name) => {
          const { group } = await settingsClient.createGroup({ name });
          await dispatch(fetchGroups());
          if (group) {
            await navigate(`/settings/groups/${group.id}`);
          }
        }}
      />
    </Stack>
  );
}

function GroupPage({ groupId }: { groupId: string }) {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const users = useAppSelector((root) => root.users.users);
  const [group, setGroup] = useState<Group | null>(null);
  const [members, setMembers] = useState<Account[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<'rename' | 'delete' | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await settingsClient.getGroup({ id: groupId });
      setGroup(res.group ? toGroup(res.group) : null);
      setMembers(res.members.map(toAccount));
      setError(null);
    } catch (failure) {
      setError(errorMessage(failure));
    }
  }, [groupId]);

  useEffect(() => {
    // Loading sets the state when the request finishes.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    void dispatch(fetchUsers());
  }, [load, dispatch]);

  async function act(action: () => Promise<unknown>) {
    setBusy(true);
    try {
      await action();
      await load();
      void dispatch(fetchGroups());
    } catch (failure) {
      setError(errorMessage(failure));
    }
    setBusy(false);
  }

  const back = (
    <Anchor component={Link} to="/settings/groups" size="sm">
      ‹ All groups
    </Anchor>
  );
  if (group === null) {
    return (
      <Stack align="flex-start">
        {back}
        {error ? <Callout kind="error">{error}</Callout> : <Loader aria-label="Loading the group" />}
      </Stack>
    );
  }

  const memberIds = new Set(members.map((m) => m.id));
  const candidates = (users ?? [])
    .filter((u) => !memberIds.has(u.id))
    .map((u) => ({ value: u.id, label: u.name ? `${u.name} (${u.email})` : u.email }));

  return (
    <Stack maw={860}>
      <div>{back}</div>
      <Row justify="space-between">
        <div>
          <Title order={3} size="h4">
            {group.name}
          </Title>
          <Text size="sm" c="dimmed">
            {memberCount(group.memberCount)}
          </Text>
        </div>
        {!group.everyone && (
          <Menu position="bottom-end">
            <Menu.Target>
              <ActionIcon variant="subtle" color="gray" aria-label={`Actions for ${group.name}`}>
                ⋯
              </ActionIcon>
            </Menu.Target>
            <Menu.Dropdown>
              <Menu.Item onClick={() => setDialog('rename')}>Rename…</Menu.Item>
              <Menu.Item color="red" onClick={() => setDialog('delete')}>
                Delete…
              </Menu.Item>
            </Menu.Dropdown>
          </Menu>
        )}
      </Row>
      {error && (
        <Callout kind="error" withCloseButton onClose={() => setError(null)}>
          {error}
        </Callout>
      )}
      {group.everyone ? (
        <Callout kind="info">Every user is in Everyone, including new ones. It can&apos;t be renamed, deleted, or have its members changed.</Callout>
      ) : (
        <Row align="flex-end">
          <MultiSelect
            label="Add members"
            placeholder={candidates.length ? 'Choose people' : 'Everyone is in this group'}
            data={candidates}
            value={adding}
            onChange={setAdding}
            searchable
            disabled={candidates.length === 0}
            flex={1}
            comboboxProps={{ withinPortal: true }}
          />
          <Button
            disabled={adding.length === 0 || busy}
            onClick={() =>
              void act(async () => {
                await settingsClient.addGroupMembers({ groupId, userIds: adding });
                setAdding([]);
              })
            }
          >
            Add
          </Button>
        </Row>
      )}
      <Table verticalSpacing="sm" aria-label="Members">
        <Table.Thead>
          <Table.Tr>
            <Table.Th>Name</Table.Th>
            <Table.Th>Email</Table.Th>
            {!group.everyone && <Table.Th aria-label="Actions" />}
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {members.map((member) => (
            <Table.Tr key={member.id}>
              <Table.Td>
                <Text size="sm">{member.name}</Text>
              </Table.Td>
              <Table.Td>
                <Text size="sm">{member.email}</Text>
              </Table.Td>
              {!group.everyone && (
                <Table.Td>
                  <Row justify="flex-end">
                    <Button
                      size="compact-sm"
                      variant="subtle"
                      color="red"
                      disabled={busy}
                      aria-label={`Remove ${member.name || member.email}`}
                      onClick={() => void act(() => settingsClient.removeGroupMember({ groupId, userId: member.id }))}
                    >
                      Remove
                    </Button>
                  </Row>
                </Table.Td>
              )}
            </Table.Tr>
          ))}
          {members.length === 0 && (
            <Table.Tr>
              <Table.Td colSpan={3}>
                <Text size="sm" c="dimmed">
                  No members yet.
                </Text>
              </Table.Td>
            </Table.Tr>
          )}
        </Table.Tbody>
      </Table>

      <NameDialog
        key={dialog ?? 'closed'}
        opened={dialog === 'rename'}
        title={`Rename ${group.name}`}
        action="Rename"
        initial={group.name}
        onClose={() => setDialog(null)}
        onSave={async (name) => {
          await settingsClient.renameGroup({ id: groupId, name });
          await load();
          void dispatch(fetchGroups());
        }}
      />
      <Modal opened={dialog === 'delete'} onClose={() => setDialog(null)} title={`Delete ${group.name}?`}>
        <Stack>
          <Text size="sm">
            Its members stay in Glint, but lose what was shared with the group.
          </Text>
          <Row justify="flex-end">
            <Button variant="default" onClick={() => setDialog(null)}>
              Cancel
            </Button>
            <Button
              color="red"
              onClick={() =>
                void act(async () => {
                  await settingsClient.deleteGroup({ id: groupId });
                  setDialog(null);
                  notifications.show({ message: `Deleted ${group.name}` });
                  await navigate('/settings/groups');
                })
              }
            >
              Delete group
            </Button>
          </Row>
        </Stack>
      </Modal>
    </Stack>
  );
}

function NameDialog({
  opened,
  title,
  action,
  initial,
  onClose,
  onSave,
}: {
  opened: boolean;
  title: string;
  action: string;
  initial: string;
  onClose: () => void;
  onSave: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await onSave(name);
      onClose();
    } catch (failure) {
      setError(errorMessage(failure));
    }
    setSaving(false);
  }

  return (
    <Modal opened={opened} onClose={onClose} title={title}>
      <form onSubmit={(event) => void submit(event)}>
        <Stack>
          <TextInput label="Name" value={name} onChange={(e) => setName(e.currentTarget.value)} required maxLength={100} data-autofocus />
          {error && <Callout kind="error">{error}</Callout>}
          <Row justify="flex-end">
            <Button variant="default" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={saving}>
              {action}
            </Button>
          </Row>
        </Stack>
      </form>
    </Modal>
  );
}
