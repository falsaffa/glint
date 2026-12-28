import { Badge, Box, Button, Chip, Group, Paper, SegmentedControl, Select, Skeleton, Stack, Table, Text, TextInput, Title, UnstyledButton } from '@mantine/core';
import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';

import { contextClient, suggestionClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { Callout } from '../../components/Callout';
import { Glow } from '../../components/Glow';
import { SearchIcon } from '../../components/icons';
import { ContextStatus, ContextType, type ContextSummary, type MissingWord } from '../../gen/glint/v1/context_pb';
import type { Suggestion } from '../../gen/glint/v1/suggestion_pb';
import { useRole } from '../session/useRole';
import {
  entryTypes,
  hasWords,
  isOwn,
  isWanted,
  listed,
  nameOf,
  namesOf,
  newOwnPath,
  placeOf,
  typeList,
  type ConnectionNames,
  type EntryType,
} from './entries';
import { GuideDialog } from './GuideDialog';
import { MissingList } from './MissingList';
import { SuggestionList } from './SuggestionList';
import { dayOf } from './suggestions';

/**
 * What the organization's words mean, at /context, for everyone. Admins add and
 * change it, and others suggest. Mine has what only the user's AI apps use, and
 * admins can see everyone's, and what AI apps looked up that nobody has defined.
 */
export function ContextPage() {
  const isAdmin = useRole() === 'admin';
  const [entries, setEntries] = useState<ContextSummary[] | null>(null);
  const [archived, setArchived] = useState<ContextSummary[]>([]);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [missing, setMissing] = useState<MissingWord[]>([]);
  /** Goes up to load everything again, after a word was dealt with. */
  const [load, setLoad] = useState(0);
  const [names, setNames] = useState<ConnectionNames>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [guiding, setGuiding] = useState(false);
  const [search, setSearch] = useSearchParams();

  useEffect(() => {
    const loading = new AbortController();
    const { signal } = loading;
    Promise.all([
      contextClient.listContext({}, { signal }),
      suggestionClient.listSuggestions({}, { signal }),
      isAdmin ? contextClient.listMissingContext({}, { signal }) : null,
    ]).then(
      ([{ entries, archived, connections }, { suggestions }, missing]) => {
        setEntries(entries);
        setArchived(archived);
        setNames(namesOf([...connections, ...(missing?.connections ?? [])]));
        setSuggestions(suggestions);
        setMissing(missing?.words ?? []);
      },
      (problem: unknown) => !signal.aborted && setError(errorMessage(problem)),
    );
    return () => loading.abort();
  }, [isAdmin, load]);

  const organizations = entries?.filter((entry) => !isOwn(entry)) ?? [];
  const mine = entries?.filter((entry) => isOwn(entry) && entry.mine) ?? [];
  const empty = entries !== null && organizations.length === 0;
  // With nothing else to see, what waits for an admin comes first.
  const view = search.get('show') ?? (empty && suggestions.length > 0 ? 'suggestions' : 'organization');
  const suggesting = view === 'suggestions';
  /** In place of the search, on what would be an empty list of the organization's. */
  const starting = empty && view === 'organization';
  const views = [
    { value: 'organization', label: 'Organization' },
    { value: 'mine', label: counted('Mine', mine.length) },
    ...(isAdmin ? [{ value: 'everyones', label: 'Everyone’s' }] : []),
    ...(isAdmin || suggestions.length > 0 || suggesting
      ? [{ value: 'suggestions', label: counted(isAdmin ? 'To review' : 'Your suggestions', suggestions.length) }]
      : []),
    ...(isAdmin ? [{ value: 'missing', label: counted('Missing', missing.length) }] : []),
  ];

  // On a phone, the chosen one can be past the edge.
  const tabs = useRef<HTMLDivElement>(null);
  const loaded = entries !== null;
  useEffect(() => {
    const box = tabs.current;
    const chosen = box?.querySelector<HTMLElement>('label[data-active]');
    if (box && chosen) {
      const { left, right } = chosen.getBoundingClientRect();
      const edges = box.getBoundingClientRect();
      box.scrollLeft += Math.max(0, right - edges.right) + Math.min(0, left - edges.left);
    }
  }, [view, loaded]);

  const add = (
    <Button component={Link} to={view === 'mine' ? newOwnPath : '/context/new'} size="lg" radius="xl" flex="none">
      {isAdmin || view === 'mine' ? 'New entry' : 'Suggest an entry'}
    </Button>
  );
  const setUp = isAdmin && (
    <Button variant="subtle" onClick={() => setGuiding(true)}>
      Set up from your charts
    </Button>
  );
  return (
    <>
      <div className="glint-glow-page" aria-hidden />
      <Stack maw={1000} mx="auto" pb="xl" gap="lg">
        <Stack align="center" gap={6} pt={{ base: 24, sm: 44 }} ta="center">
          <Title order={1} fz={{ base: 30, sm: 40 }} lh={1.15}>
            Context
          </Title>
          <Text maw={560} className="glint-home-saying glint-glow-saying">
            What the business’s words mean, and how its numbers are worked out, so that everyone gets the same answers. AI
            apps connected to Glint look here first.
          </Text>
        </Stack>
        {error && (
          <Callout kind="error" title="The context didn’t load">
            {error}
          </Callout>
        )}
        {entries === null && !error && (
          <Stack align="center" gap={56} py="lg" role="status" aria-label="Loading context">
            <Skeleton h={50} maw={620} radius="xl" />
            <Skeleton h={220} radius="md" />
          </Stack>
        )}
        {starting && (
          <Glow radius="var(--mantine-radius-lg)" style={{ width: '100%', maxWidth: 620, margin: '24px auto' }}>
            <Paper radius="lg" p="xl">
              <Stack align="center" ta="center">
                <Text>
                  {isAdmin
                    ? 'Start with a word that people count in different ways, such as customer. Say what it means and which rows count, and everyone’s questions get the same answer.'
                    : 'Nothing is defined yet. Suggest what a word means here, and an admin decides.'}
                </Text>
                {add}
                {setUp}
              </Stack>
            </Paper>
          </Glow>
        )}
        {entries && !starting && (
          <Group justify="center" gap="lg" py="lg">
            <Glow style={{ flex: '1 1 260px', maxWidth: 620 }}>
              <TextInput
                aria-label="Search context"
                placeholder="Search for a word"
                leftSection={<SearchIcon size={18} />}
                value={text}
                onChange={(event) => setText(event.currentTarget.value)}
                size="lg"
                radius="xl"
                classNames={{ input: 'glint-glow-field' }}
              />
            </Glow>
            {add}
          </Group>
        )}
        {entries && (
          <>
            <Group justify="space-between" gap="sm">
              {/* A phone is too narrow for all of an admin's. */}
              <Box ref={tabs} maw="100%" style={{ overflowX: 'auto' }}>
                <SegmentedControl
                  aria-label="Show"
                  data={views}
                  value={view}
                  onChange={(show) => setSearch(show === 'organization' && !(empty && suggestions.length > 0) ? {} : { show }, { replace: true })}
                />
              </Box>
              {(suggesting || (view === 'organization' && !empty)) && setUp}
            </Group>
            {suggesting && (
              <SuggestionList
                label={isAdmin ? 'To review' : 'Your suggestions'}
                own={!isAdmin}
                suggestions={suggestions.filter(({ name, reason }) => hasWords([name, reason], text))}
              />
            )}
            {view === 'organization' && !empty && <EntryList entries={organizations} names={names} text={text} />}
            {view === 'mine' && <Mine entries={mine} names={names} text={text} />}
            {((view === 'organization' && isAdmin) || view === 'mine') && (
              <ArchivedList
                key={view}
                entries={archived.filter((entry) => isOwn(entry) === (view === 'mine') && hasWords([entry.name, ...entry.otherNames, entry.meaning], text))}
              />
            )}
            {view === 'everyones' && isAdmin && <Everyones text={text} />}
            {view === 'missing' && isAdmin && (
              <MissingList
                words={missing.filter(({ word }) => hasWords([word], text))}
                definitions={organizations}
                names={names}
                onDone={() => setLoad((n) => n + 1)}
              />
            )}
          </>
        )}
      </Stack>
      {guiding && <GuideDialog onClose={() => setGuiding(false)} />}
    </>
  );
}

const counted = (label: string, count: number) => (count > 0 ? `${label} ${count}` : label);

/** The user's own entries, and what becomes of them. */
function Mine({ entries, names, text }: { entries: ContextSummary[]; names: ConnectionNames; text: string }) {
  return (
    <>
      <Text size="sm" c="dimmed">
        Only your own AI apps use these. Admins can see them, but not change them.
      </Text>
      {entries.length === 0 ? (
        <Paper withBorder radius="md" p="xl">
          <Stack align="center" gap={4} ta="center">
            <Text fw={500}>Nothing of your own yet</Text>
            <Text size="sm" c="dimmed" maw={480}>
              When you tell an AI app what something means, or how you like your answers, it can keep that here for your
              next conversation. For that, allow it to remember when you connect it.
            </Text>
          </Stack>
        </Paper>
      ) : (
        <EntryList entries={entries} names={names} text={text} />
      )}
    </>
  );
}

/** Entries that were taken out of use, below the rest until someone asks for them. Each opens to be restored. */
function ArchivedList({ entries }: { entries: ContextSummary[] }) {
  const [shown, setShown] = useState(false);
  if (entries.length === 0) {
    return null;
  }
  return (
    <Stack gap="sm" align="flex-start">
      <Button variant="subtle" color="gray" size="xs" aria-expanded={shown} onClick={() => setShown(!shown)}>
        {shown ? 'Hide archived' : `See archived (${entries.length})`}
      </Button>
      {shown && (
        <Paper withBorder radius="md" p={6} w="100%">
          <Table verticalSpacing="sm" aria-label="Archived">
            <Table.Tbody>
              {entries.map((entry) => (
                <Table.Tr key={entry.id} className="glint-lift-row">
                  <Table.Td p={0}>
                    <UnstyledButton component={Link} to={`/context/${entry.id}`} display="block" p="sm">
                      <Text size="sm" fw={600} style={{ overflowWrap: 'anywhere' }}>
                        {entry.name}
                      </Text>
                      <Text size="sm" lineClamp={2} style={{ overflowWrap: 'anywhere' }}>
                        {entry.meaning}
                      </Text>
                      <Text size="xs" c="dimmed">
                        {entryTypes[entry.type as EntryType]?.label} · Archived by {entry.archivedBy || 'someone who left'} ·{' '}
                        {dayOf(entry.archivedAt)}
                      </Text>
                    </UnstyledButton>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Paper>
      )}
    </Stack>
  );
}

/** Everyone's own entries, for admins. The same word from several people is a word to define for all. */
function Everyones({ text }: { text: string }) {
  const [loaded, setLoaded] = useState<{ entries: ContextSummary[]; names: ConnectionNames } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const loading = new AbortController();
    contextClient.listContext({ everyones: true }, { signal: loading.signal }).then(
      ({ entries, connections }) => setLoaded({ entries: entries.filter(isOwn), names: namesOf(connections) }),
      (problem: unknown) => !loading.signal.aborted && setError(errorMessage(problem)),
    );
    return () => loading.abort();
  }, []);
  if (error) {
    return (
      <Callout kind="error" title="Everyone’s entries didn’t load">
        {error}
      </Callout>
    );
  }
  if (!loaded) {
    return <Skeleton h={160} radius="md" role="status" aria-label="Loading everyone’s entries" />;
  }
  return (
    <>
      <Text size="sm" c="dimmed">
        What people keep for themselves, by name. If several define one word, consider adding it for everyone.
      </Text>
      {loaded.entries.length === 0 ? (
        <Text size="sm">Nobody has any yet.</Text>
      ) : (
        <EntryList entries={loaded.entries} names={loaded.names} text={text} showOwner />
      )}
    </>
  );
}

/** The entries, narrowed by what's typed above, and by type and place. */
function EntryList({ entries, names, text, showOwner = false }: {
  entries: ContextSummary[];
  names: ConnectionNames;
  text: string;
  showOwner?: boolean;
}) {
  const [types, setTypes] = useState<EntryType[]>([]);
  const [place, setPlace] = useState<string | null>(null);
  const wanted = useMemo(() => entries.filter((entry) => isWanted(entry, { text, types, place })), [entries, text, types, place]);
  const places = [
    { value: 'everywhere', label: 'Everywhere' },
    ...[...names].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label)),
  ];
  return (
    <>
      <Group gap="sm" justify="space-between">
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
        <Paper withBorder radius="md" p={6}>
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
                <EntryRow key={entry.id} entry={entry} names={names} showOwner={showOwner} />
              ))}
            </Table.Tbody>
          </Table>
        </Paper>
      )}
    </>
  );
}

/** One entry. It opens when clicked anywhere, as a row in Browse does. */
function EntryRow({ entry, names, showOwner }: { entry: ContextSummary; names: ConnectionNames; showOwner: boolean }) {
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
  const sqlFor = listed(entry.queryConnectionIds.map((id) => nameOf(names, id)));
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
          {entry.changeSuggested && (
            <Badge variant="light" size="sm" tt="none">
              Change suggested
            </Badge>
          )}
          {entry.status === ContextStatus.INFERRED && (
            <Badge color="gray" variant="light" size="sm" tt="none">
              Inferred
            </Badge>
          )}
          {entry.overruledBy && (
            <Badge color="gray" variant="outline" size="sm" tt="none">
              The organization’s is used
            </Badge>
          )}
        </Group>
        <Text size="sm" lineClamp={2} style={{ overflowWrap: 'anywhere' }}>
          {entry.meaning}
        </Text>
        {showOwner && (
          <Text size="xs" c="dimmed">
            {entry.owner}
          </Text>
        )}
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
        {entry.attachments > 0 && (
          <Text size="xs" c="dimmed">
            {entry.attachments} attached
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
