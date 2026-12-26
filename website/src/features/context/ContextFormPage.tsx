import {
  Button,
  Group,
  Input,
  Loader,
  Modal,
  MultiSelect,
  Radio,
  SegmentedControl,
  Stack,
  TagsInput,
  Text,
  Textarea,
  TextInput,
  Title,
} from '@mantine/core';
import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useBlocker, useNavigate, useParams, useSearchParams } from 'react-router';

import { chartClient, contextClient, suggestionClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { Callout } from '../../components/Callout';
import { ContextType } from '../../gen/glint/v1/context_pb';
import { SuggestionStatus } from '../../gen/glint/v1/suggestion_pb';
import type { Connection } from '../connections/connectionsSlice';
import { useConnections } from '../connections/useConnections';
import { chartsOf } from '../documents/documentSlice';
import { useRole } from '../session/useRole';
import { AttachedDashboardEditor } from './AttachedDashboardEditor';
import { AttachedDocumentEditor } from './AttachedDocumentEditor';
import { AttachmentFields } from './AttachmentFields';
import { CantAttach, openToChange, type AttachedContent, type AttachmentDraft, type Holder } from './attachments';
import {
  draftFrom,
  emptyDraft,
  metricFrom,
  newKey,
  nextConnection,
  toInput,
  withConnection,
  type ChartDraft,
  type EntryDraft,
} from './draft';
import { entryTypes, isOwn, namesOf, typeList, type ConnectionNames, type EntryType } from './entries';
import { EntryChartEditor } from './EntryChartEditor';
import { MetricFields } from './MetricFields';
import { SegmentFields } from './SegmentFields';
import { suggestionPath } from './suggestions';
import { useTableNames } from './useTableNames';

/** What opens in the form, and what saving does with it. */
interface Opened {
  title: string;
  startsAs: EntryDraft;
  /** The names of connections it has, which the user may not be able to query. */
  names: ConnectionNames;
  /** Whether it has more, for databases that the user can't query, which stays. */
  moreHidden: boolean;
  /** Where what it has attached is saved, if it has any. */
  holder: Holder | null;
  /** Whether it's only the user's, rather than for everyone. */
  own: boolean;
  /** Asks for the reason for a change, if it's kept. */
  reason: { label: string; description: string; required: boolean } | null;
  submit: string;
  /** Saves it, and returns the page to open next. */
  save: (input: ReturnType<typeof toInput>, reason: string) => Promise<string>;
  /** Where Cancel goes. */
  back: string;
}

/**
 * Adds an entry at /context/new, or changes one at /context/{id}/edit. For the
 * organization's, only admins save it: from anyone else, it's a suggestion. With
 * ?for=me, it's the user's own, and ?from={id} makes someone's own entry the
 * organization's. ?word= and ?connection= start with a word that was looked up
 * and not found. At /context/suggestions/{id}/edit, an admin changes a
 * suggestion and approves it.
 */
export function ContextFormPage() {
  const { entryId, suggestionId } = useParams();
  // Make this a metric, in a saved chart's menu, starts from a copy of it.
  const [search] = useSearchParams();
  const chartId = search.get('chart');
  const fromId = search.get('from');
  const isForMe = search.get('for') === 'me';
  const word = search.get('word');
  const connectionId = search.get('connection');
  const isAdmin = useRole() === 'admin';
  const { items, error: connectionsError } = useConnections();
  const [opened, setOpened] = useState<{ key: string; form: Opened } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const key = [suggestionId, entryId, chartId, fromId, isForMe, word, connectionId, isAdmin].join(' ');

  useEffect(() => {
    if (suggestionId && !isAdmin) {
      return;
    }
    const opening = new AbortController();
    const open = suggestionId
      ? openSuggestion(suggestionId, opening.signal)
      : entryId
        ? openEntry(entryId, isAdmin, opening.signal)
        : openNew({ chartId, fromId, isForMe, word, connectionId }, isAdmin, opening.signal);
    open.then(
      (form) => !opening.signal.aborted && setOpened({ key, form }),
      (problem: unknown) => !opening.signal.aborted && setError(problem instanceof Missing ? problem.message : errorMessage(problem)),
    );
    return () => opening.abort();
  }, [suggestionId, entryId, chartId, fromId, isForMe, word, connectionId, isAdmin, key]);

  if (suggestionId && !isAdmin) {
    return <Navigate to={suggestionPath(suggestionId)} replace />;
  }
  const problem = error ?? (items === null ? connectionsError : null);
  if (problem) {
    return (
      <Callout kind="error" title="The entry didn’t open" maw={560}>
        {problem}
      </Callout>
    );
  }
  if (items === null || opened?.key !== key) {
    return <Loader aria-label="Opening the entry" />;
  }
  return <EntryForm key={key} opened={opened.form} connections={items} />;
}

/** Something the form needs that's gone, with a message for the user. */
class Missing extends Error {}

const changeReason = { label: 'Why it’s changing', description: 'Optional. It’s kept in the history.', required: false };
const suggestedReason = { label: 'Why', description: 'An admin reads it, and decides.', required: true };

/** What a new entry starts from, and whose it is. */
interface Start {
  chartId: string | null;
  fromId: string | null;
  isForMe: boolean;
  /** A word that was looked up and not found, and where. */
  word: string | null;
  connectionId: string | null;
}

async function openNew({ chartId, fromId, isForMe, word, connectionId }: Start, isAdmin: boolean, signal: AbortSignal): Promise<Opened> {
  if (fromId) {
    return openShared(fromId, isAdmin, signal);
  }
  let startsAs = emptyDraft();
  if (chartId) {
    const { chart } = await chartClient.getChart({ id: chartId }, { signal });
    if (!chart?.connectionId) {
      throw new Missing('This chart’s database was deleted, so it can’t be a metric.');
    }
    startsAs = metricFrom(chart);
  }
  if (word) {
    // Whether it applies only there is still theirs to say.
    startsAs = { ...startsAs, name: word, connectionIds: connectionId ? [connectionId] : [] };
  }
  const common = { startsAs, names: new Map<string, string>(), moreHidden: false, holder: null, own: isForMe, back: isForMe ? '/context?show=mine' : word ? '/context?show=missing' : '/context' };
  if (isForMe) {
    return {
      ...common,
      title: 'New entry of your own',
      reason: null,
      submit: 'Add entry',
      save: async (input) => `/context/${(await contextClient.saveContext({ input, confirmed: true })).entry!.id}`,
    };
  }
  return isAdmin
    ? {
        ...common,
        title: 'New entry',
        reason: null,
        submit: 'Add entry',
        save: async (input) => `/context/${(await contextClient.createContext({ input })).entry!.id}`,
      }
    : {
        ...common,
        title: 'Suggest an entry',
        reason: suggestedReason,
        submit: 'Suggest it',
        save: async (input, reason) => suggestionPath((await suggestionClient.suggestContext({ input, reason })).id),
      };
}

/** An entry in the form, which Cancel goes back to. */
async function find(id: string, signal: AbortSignal) {
  const { entries, connections } = await contextClient.getContext({ ids: [id] }, { signal });
  const [found] = entries;
  if (!found) {
    throw new Missing('This entry doesn’t exist any more. Someone may have deleted it.');
  }
  if (found.archivedAt) {
    throw new Missing('This entry is archived. Restore it on its page to change it.');
  }
  const { moreHidden } = found;
  return {
    found,
    common: { startsAs: draftFrom(found.entry!), names: namesOf(connections), moreHidden, holder: { contextId: id }, own: false, back: `/context/${id}` },
  };
}

/** Makes someone's own entry the organization's, or suggests that. */
async function openShared(fromId: string, isAdmin: boolean, signal: AbortSignal): Promise<Opened> {
  const { found, common } = await find(fromId, signal);
  const { name } = found.entry!;
  return isAdmin
    ? {
        ...common,
        title: `Add ${name} for everyone`,
        reason: null,
        submit: 'Add for everyone',
        save: async (input) => `/context/${(await contextClient.createContext({ input, fromId })).entry!.id}`,
      }
    : {
        ...common,
        title: `Suggest ${name} for everyone`,
        reason: suggestedReason,
        submit: 'Suggest it',
        save: async (input, reason) => suggestionPath((await suggestionClient.suggestContext({ input, reason, fromId })).id),
      };
}

async function openEntry(id: string, isAdmin: boolean, signal: AbortSignal): Promise<Opened> {
  const { found, common } = await find(id, signal);
  const { entry, version, mine } = found;
  if (isOwn(found)) {
    if (!mine) {
      throw new Missing('This is someone’s own entry, which only they can change.');
    }
    return {
      ...common,
      own: true,
      title: `Edit ${entry!.name}`,
      reason: changeReason,
      submit: 'Save changes',
      save: async (input, reason) => {
        await contextClient.saveContext({ id, version, input, reason, confirmed: true });
        return `/context/${id}`;
      },
    };
  }
  return isAdmin
    ? {
        ...common,
        title: `Edit ${entry!.name}`,
        reason: changeReason,
        submit: 'Save changes',
        save: async (input, reason) => {
          await contextClient.updateContext({ id, version, input, reason });
          return `/context/${id}`;
        },
      }
    : {
        ...common,
        title: `Suggest a change to ${entry!.name}`,
        reason: suggestedReason,
        submit: 'Suggest it',
        save: async (input, reason) => suggestionPath((await suggestionClient.suggestContext({ id, version, input, reason })).id),
      };
}

async function openSuggestion(id: string, signal: AbortSignal): Promise<Opened> {
  const { suggestion, input, entry, connections, moreHidden } = await suggestionClient.getSuggestion({ id }, { signal });
  if (!input || suggestion!.status !== SuggestionStatus.OPEN) {
    throw new Missing('This suggestion can’t be edited. It was decided on already, or it removes the entry.');
  }
  return {
    title: `Edit and approve ${input.name}`,
    startsAs: draftFrom(input),
    names: namesOf(connections),
    moreHidden,
    holder: { suggestionId: id },
    own: false,
    reason: null,
    submit: 'Approve',
    save: async (input) => {
      const { entryId } = await suggestionClient.approveSuggestion({ id, version: entry?.version, input });
      return `/context/${entryId}`;
    },
    back: suggestionPath(id),
  };
}

/** What people can type for a table of a connection in a list with others. */
const tableValue = (connectionId: string, table: string) => `${connectionId} ${table}`;

function EntryForm({ opened, connections }: { opened: Opened; connections: Connection[] }) {
  const navigate = useNavigate();
  const { title, startsAs: original, names, moreHidden, holder, own, reason: asked, submit, back } = opened;
  const [draft, setDraft] = useState(original);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  /** The chart in the editor, which takes the form's place. */
  const [editing, setEditing] = useState<{ chart: ChartDraft | null; startsOn: string } | null>(null);
  /** An attachment in its editor, in the same way. */
  const [changing, setChanging] = useState<{ attachment: AttachmentDraft; content: AttachedContent } | null>(null);
  const saved = useRef(false);

  const change = (next: EntryDraft) => {
    setDraft(next);
    setFailure(null);
  };
  const set = (part: Partial<EntryDraft>) => change({ ...draft, ...part });
  const changed = editing !== null || changing !== null || JSON.stringify(toInput(draft)) !== JSON.stringify(toInput(original));

  const save = async () => {
    if (draft.everywhere === null) {
      setFailure('Choose where it applies: everywhere, or on which connections.');
      return;
    }
    if (draft.attachments.some((a) => !a.name.trim())) {
      setFailure('Name each chart, dashboard, and document that’s attached.');
      return;
    }
    if (asked?.required && !reason.trim()) {
      setFailure('Say why, for the admins who decide.');
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      const next = await opened.save(toInput(draft), reason);
      saved.current = true;
      await navigate(next);
    } catch (error) {
      setFailure(errorMessage(error));
      setBusy(false);
    }
  };

  const guard = <LeaveGuard changed={changed} saved={saved} />;
  if (editing) {
    const { chart, startsOn } = editing;
    return (
      <>
        {guard}
        <EntryChartEditor
          title={draft.name.trim() ? `Chart for ${draft.name.trim()}` : 'Chart for the metric'}
          chart={chart}
          startsOn={startsOn}
          connections={connections}
          taken={draft.charts.filter((c) => c !== chart).map((c) => c.connectionId)}
          onCancel={() => setEditing(null)}
          onUse={({ connectionId, sql, config, filters }) => {
            const made = { connectionId, sql, config, filters };
            const charts = chart
              ? draft.charts.map((c) => (c === chart ? { ...c, ...made } : c))
              : [...draft.charts, { ...made, key: newKey(), addsUp: false }];
            change(withConnection({ ...draft, charts }, connectionId));
            setEditing(null);
          }}
        />
      </>
    );
  }
  if (changing) {
    const { attachment, content } = changing;
    const done = (part: Partial<AttachmentDraft>) => {
      set({ attachments: draft.attachments.map((a) => (a.key === attachment.key ? { ...a, ...part } : a)) });
      setChanging(null);
    };
    return (
      <>
        {guard}
        {content.kind === 'chart' ? (
          <EntryChartEditor
            title={attachment.name.trim() || 'Untitled chart'}
            chart={content.chart}
            startsOn={connections[0]?.id ?? ''}
            connections={connections}
            onCancel={() => setChanging(null)}
            onUse={({ connectionId, sql, config, filters }) =>
              done({ content: { kind: 'chart', chart: { connectionId, sql, config, filters } } })
            }
          />
        ) : content.kind === 'document' ? (
          <AttachedDocumentEditor
            document={{ ...content.document, name: attachment.name }}
            imageUploads={content.imageUploads}
            connections={connections}
            onCancel={() => setChanging(null)}
            onUse={(document) => done({ content: { ...content, document }, titles: chartsOf(document).map((c) => c.title) })}
          />
        ) : (
          <AttachedDashboardEditor
            dashboard={{ ...content.dashboard, name: attachment.name }}
            connections={connections}
            onCancel={() => setChanging(null)}
            onUse={(dashboard) =>
              done({ content: { kind: 'dashboard', dashboard }, titles: dashboard.charts.map((c) => c.title) })
            }
          />
        )}
      </>
    );
  }

  const { label, about, example } = entryTypes[draft.type];
  // SQL is only for those who can query something.
  const types = typeList.filter(
    (type) => connections.length > 0 || type === original.type || (type !== ContextType.SEGMENT && type !== ContextType.METRIC),
  );
  const places = [
    ...connections.map(({ id, name }) => ({ value: id, label: name })),
    ...[...names].filter(([id]) => !connections.some((c) => c.id === id)).map(([value, label]) => ({ value, label })),
  ];
  const namePlaceholder: Record<EntryType, string> = {
    [ContextType.GLOSSARY]: 'Churn',
    [ContextType.SEGMENT]: 'Customer',
    [ContextType.METRIC]: 'Net sales',
    [ContextType.NOTE]: 'Amounts are in cents',
    [ContextType.PREFERENCE]: 'Bar charts',
  };
  return (
    <Stack maw={680} mx="auto">
      {guard}
      <Title order={2}>{title}</Title>
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <Stack gap="lg">
          <Input.Wrapper label="Type" labelElement="div" description={about}>
            <SegmentedControl
              aria-label="Type"
              mt={4}
              fullWidth
              data={types.map((type) => ({ value: String(type), label: entryTypes[type].label }))}
              value={String(draft.type)}
              onChange={(type) => set({ type: Number(type) as EntryType })}
            />
          </Input.Wrapper>
          <TextInput
            label="Name"
            placeholder={namePlaceholder[draft.type]}
            value={draft.name}
            onChange={(event) => set({ name: event.currentTarget.value })}
          />
          <TagsInput
            label="Other names"
            description="What else people call it, so that it’s found by those too. Press Enter after each."
            value={draft.otherNames}
            onChange={(otherNames) => set({ otherNames })}
            // A name that was typed but not entered is still meant.
            acceptValueOnBlur
          />
          <Textarea
            label={draft.type === ContextType.PREFERENCE || draft.type === ContextType.NOTE ? label : 'Meaning'}
            description="In words that anyone here would understand"
            placeholder={example}
            value={draft.meaning}
            onChange={(event) => set({ meaning: event.currentTarget.value })}
            autosize
            minRows={3}
          />
          <Radio.Group
            label="Applies"
            value={draft.everywhere === null ? null : draft.everywhere ? 'everywhere' : 'some'}
            onChange={(where) => set({ everywhere: where === 'everywhere' })}
          >
            <Stack gap="xs" mt={6}>
              <Radio
                value="everywhere"
                label="Everywhere"
                description="It’s true of the whole business, on every connection, those added later too"
              />
              <Radio value="some" label="Only on some connections" />
              {draft.everywhere === false && (
                <MultiSelect
                  aria-label="Connections"
                  placeholder={draft.connectionIds.length === 0 ? 'Choose connections' : undefined}
                  data={places}
                  value={draft.connectionIds}
                  onChange={(connectionIds) => set({ connectionIds })}
                  ml={28}
                />
              )}
            </Stack>
          </Radio.Group>
          {draft.type === ContextType.SEGMENT && (
            <SegmentFields draft={draft} onChange={change} connections={connections} />
          )}
          {draft.type === ContextType.METRIC && (
            <MetricFields
              draft={draft}
              onChange={change}
              connections={connections}
              onEdit={(chart) =>
                setEditing({
                  chart,
                  startsOn: nextConnection(draft, draft.charts.map((c) => c.connectionId), connections.map((c) => c.id)),
                })
              }
            />
          )}
          {draft.type === ContextType.NOTE && draft.everywhere !== null && (
            <NoteTables draft={draft} onChange={change} connections={connections} />
          )}
          <AttachmentFields
            attachments={draft.attachments}
            onChange={(attachments) => set({ attachments })}
            canAttach={connections.length > 0}
            own={own}
            onEdit={async (attachment) => {
              try {
                setChanging({ attachment, content: await openToChange(attachment, holder) });
                return null;
              } catch (error) {
                return error instanceof CantAttach ? error.message : errorMessage(error);
              }
            }}
          />
          {moreHidden && (
            <Text size="sm" c="dimmed">
              It has more, for databases that you can’t query. That stays as it is.
            </Text>
          )}
          {asked && (
            <TextInput
              label={asked.label}
              description={asked.description}
              value={reason}
              onChange={(event) => {
                setReason(event.currentTarget.value);
                setFailure(null);
              }}
            />
          )}
          {failure && (
            <Callout kind="error" title="That didn’t work">
              <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>
                {failure}
              </Text>
            </Callout>
          )}
          <Group>
            <Button type="submit" loading={busy}>
              {submit}
            </Button>
            <Button
              variant="subtle"
              color="gray"
              component={Link}
              to={back}
            >
              Cancel
            </Button>
          </Group>
        </Stack>
      </form>
    </Stack>
  );
}

/** The tables a note is about, so that an app gets it with them. */
function NoteTables({ draft, onChange, connections }: { draft: EntryDraft; onChange: (draft: EntryDraft) => void; connections: Connection[] }) {
  const applies = connections.filter(({ id }) => draft.everywhere || draft.connectionIds.includes(id));
  const names = useTableNames(applies.map((c) => c.id));
  const data = applies.map(({ id, name }) => {
    const loaded = names[id];
    const tables = new Set(loaded && 'tables' in loaded ? loaded.tables : []);
    // One that's gone stays, to show what it was.
    draft.tables.filter((t) => t.connectionId === id).forEach((t) => tables.add(t.table));
    return { group: name, items: [...tables].map((table) => ({ value: tableValue(id, table), label: table })) };
  });
  const shown = new Set(data.flatMap(({ items }) => items.map(({ value }) => value)));
  const failed = applies.flatMap(({ id, name }) => {
    const loaded = names[id];
    return loaded && 'failure' in loaded ? [`${name}: ${loaded.failure}`] : [];
  });
  return (
    <MultiSelect
      label="Tables"
      description="Optional. AI apps get a note about particular tables when they look at those, and any other note from the start."
      placeholder={draft.tables.length === 0 ? 'Choose tables' : undefined}
      data={data}
      value={draft.tables.map((t) => tableValue(t.connectionId, t.table)).filter((value) => shown.has(value))}
      onChange={(values) =>
        onChange({
          ...draft,
          tables: values.map((value) => {
            const space = value.indexOf(' ');
            return { connectionId: value.slice(0, space), table: value.slice(space + 1) };
          }),
        })
      }
      error={failed.length > 0 ? failed.join('\n') : undefined}
      searchable
      limit={100}
      nothingFoundMessage="No table has this name"
    />
  );
}

/** Asks before leaving a form with changes, whether to another page or by reloading. */
function LeaveGuard({ changed, saved }: { changed: boolean; saved: { current: boolean } }) {
  const blocker = useBlocker(() => changed && !saved.current);
  useEffect(() => {
    if (!changed) {
      return;
    }
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [changed]);
  return (
    <Modal opened={blocker.state === 'blocked'} onClose={() => blocker.reset?.()} title="Leave without saving?">
      <Stack>
        <Text size="sm">Your changes to this entry will be lost.</Text>
        <Group justify="flex-end">
          <Button variant="default" onClick={() => blocker.reset?.()}>
            Stay
          </Button>
          <Button color="red" onClick={() => blocker.proceed?.()}>
            Leave
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
