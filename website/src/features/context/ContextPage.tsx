import { Alert, Badge, Button, Card, Chip, Group, Loader, Select, Stack, Table, Text, TextInput, Title } from '@mantine/core';
import { useEffect, useMemo, useState, type MouseEvent } from 'react';
import { Link, useNavigate } from 'react-router';

import { contextClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { SearchIcon } from '../../components/icons';
import { ContextType, type ContextSummary } from '../../gen/glint/v1/context_pb';
import { useRole } from '../session/useRole';
import { entryTypes, isWanted, listed, nameOf, namesOf, placeOf, typeList, type ConnectionNames, type EntryType } from './entries';

/** What the organization's words mean, at /context, for everyone. Admins add and change it. */
export function ContextPage() {
  const isAdmin = useRole() === 'admin';
  const [entries, setEntries] = useState<ContextSummary[] | null>(null);
  const [names, setNames] = useState<ConnectionNames>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [types, setTypes] = useState<EntryType[]>([]);
  const [place, setPlace] = useState<string | null>(null);

  useEffect(() => {
    const loading = new AbortController();
    contextClient.listContext({}, { signal: loading.signal }).then(
      ({ entries, connections }) => {
        setEntries(entries);
        setNames(namesOf(connections));
      },
      (problem: unknown) => !loading.signal.aborted && setError(errorMessage(problem)),
    );
    return () => loading.abort();
  }, []);

  const wanted = useMemo(() => entries?.filter((entry) => isWanted(entry, { text, types, place })), [entries, text, types, place]);
  const places = [
    { value: 'everywhere', label: 'Everywhere' },
    ...[...names].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label)),
  ];

  return (
    <Stack maw={1000} mx="auto">
      <Group justify="space-between" align="flex-start" wrap="nowrap">
        <div>
          <Title order={2}>Context</Title>
          <Text size="sm" c="dimmed">
            What the business’s words mean, and how its numbers are worked out, so that everyone gets the same answers. AI
            apps connected to Glint look here first.
          </Text>
        </div>
        {isAdmin && entries !== null && entries.length > 0 && (
          <Button component={Link} to="/context/new" flex="none">
            New entry
          </Button>
        )}
      </Group>
      {error && (
        <Alert color="red" title="The context didn’t load">
          {error}
        </Alert>
      )}
      {entries === null && !error && <Loader aria-label="Loading context" />}
      {entries?.length === 0 && (
        <Card withBorder>
          <Stack align="flex-start">
            {isAdmin ? (
              <>
                <Text>
                  Start with a word that people count in different ways, such as customer. Say what it means and which rows
                  count, and everyone’s questions get the same answer.
                </Text>
                <Button component={Link} to="/context/new">
                  New entry
                </Button>
              </>
            ) : (
              <Text>Nothing is defined yet. Admins add what the organization’s words mean here.</Text>
            )}
          </Stack>
        </Card>
      )}
      {wanted && entries!.length > 0 && (
        <>
          <Group gap="sm">
            <TextInput
              aria-label="Search context"
              placeholder="Search"
              leftSection={<SearchIcon size={16} />}
              value={text}
              onChange={(event) => setText(event.currentTarget.value)}
              flex={1}
              miw={180}
            />
            <Chip.Group multiple value={types.map(String)} onChange={(value) => setTypes(value.map(Number) as EntryType[])}>
              <Group gap={6} role="group" aria-label="Type">
                {typeList.map((type) => (
                  <Chip key={type} value={String(type)} size="xs">
                    {entryTypes[type].plural}
                  </Chip>
                ))}
              </Group>
            </Chip.Group>
            <Select
              aria-label="Applies"
              placeholder="Applies anywhere"
              data={places}
              value={place}
              onChange={setPlace}
              clearable
              w={190}
            />
          </Group>
          {wanted.length === 0 ? (
            <Text c="dimmed" size="sm">
              Nothing matches.
            </Text>
          ) : (
            <Table verticalSpacing="sm" aria-label="Context">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Name</Table.Th>
                  <Table.Th w={110} visibleFrom="sm">Type</Table.Th>
                  <Table.Th w={200} visibleFrom="sm">Applies</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {wanted.map((entry) => (
                  <EntryRow key={entry.id} entry={entry} names={names} />
                ))}
              </Table.Tbody>
            </Table>
          )}
        </>
      )}
    </Stack>
  );
}

/** One entry. It opens when clicked anywhere, as a row in Browse does. */
function EntryRow({ entry, names }: { entry: ContextSummary; names: ConnectionNames }) {
  const navigate = useNavigate();
  const to = `/context/${entry.id}`;
  const open = (event: MouseEvent) => {
    if ((event.target as HTMLElement).closest('a') || !window.getSelection()?.isCollapsed) {
      return;
    }
    if (event.metaKey || event.ctrlKey) {
      window.open(to, '_blank', 'noopener');
      return;
    }
    void navigate(to);
  };
  const sqlFor = listed(entry.sqlConnectionIds.map((id) => nameOf(names, id)));
  return (
    <Table.Tr className="glint-lift-row" onClick={open}>
      <Table.Td>
        <Group gap="xs">
          <Text component={Link} to={to} c="inherit" td="none" fw={600} size="sm" style={{ overflowWrap: 'anywhere' }}>
            {entry.name}
          </Text>
          {entry.needsAttention.length > 0 && (
            <Badge color="yellow" variant="light" size="sm" tt="none">
              Needs attention
            </Badge>
          )}
        </Group>
        <Text size="sm" lineClamp={2} style={{ overflowWrap: 'anywhere' }}>
          {entry.meaning}
        </Text>
        {/* In a narrow window, in place of their columns. */}
        <Text size="xs" c="dimmed" hiddenFrom="sm">
          {entryTypes[entry.type as EntryType]?.label} · {placeOf(entry, names)}
        </Text>
        {entry.otherNames.length > 0 && (
          <Text size="xs" c="dimmed">
            Also: {entry.otherNames.join(', ')}
          </Text>
        )}
        {sqlFor && entry.everywhere && (
          <Text size="xs" c="dimmed">
            {entry.type === ContextType.METRIC ? 'Charts' : 'Conditions'} for {sqlFor}
          </Text>
        )}
      </Table.Td>
      <Table.Td visibleFrom="sm">
        <Text size="sm" c="dimmed">
          {entryTypes[entry.type as EntryType]?.label}
        </Text>
      </Table.Td>
      <Table.Td visibleFrom="sm">
        <Text size="sm" c="dimmed">
          {placeOf(entry, names)}
        </Text>
      </Table.Td>
    </Table.Tr>
  );
}
