import {
  Anchor,
  Box,
  Button,
  Group,
  Loader,
  Popover,
  Select,
  Stack,
  Switch,
  Text,
  TextInput,
} from '@mantine/core';
import { useEffect, useRef, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router';

import { auditClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { Callout } from '../../components/Callout';
import { SearchIcon } from '../../components/icons';
import { useAppDispatch, useAppSelector } from '../../store';
import { ClearHalf } from '../filters/ClearHalf';
import { decodeTime, describeTime, encodeTime } from '../filters/time';
import { TimePicker } from '../filters/TimePicker';
import { fetchUsers } from '../settings/usersSlice';
import { EntryList } from './EntryList';
import { OptionsDialog, type Options } from './OptionsDialog';
import { useEntries } from './useEntries';
import { kinds } from './wording';

/** How long to wait after a key is pressed before searching, in milliseconds. */
const typingPause = 300;

/** Settings › Audit log: who did what in Glint. Each visit starts afresh, such as from a notification. */
export function AuditLogTab() {
  const { key, state } = useLocation();
  const [visit, setVisit] = useState(key);
  // Choosing a filter changes the address too, but isn't another visit.
  if (key !== visit && !(state as { filtering?: boolean } | null)?.filtering) {
    setVisit(key);
  }
  return <AuditLog key={visit} />;
}

function AuditLog() {
  const dispatch = useAppDispatch();
  const users = useAppSelector((state) => state.users.users);
  const [params, setParams] = useSearchParams();
  const [options, setOptions] = useState<Options | null>(null);
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [now] = useState(() => Date.now());

  const get = (name: string) => params.get(name) ?? '';
  const filters = { who: get('who'), about: params.has('about'), kind: get('kind'), when: get('when'), search: get('q') };
  const filtered = Boolean(filters.who || filters.kind || filters.when || filters.search);
  const { entries, current, loadOlder, reload } = useEntries(filters);

  const set = (changes: Record<string, string>) =>
    setParams(
      (before) => {
        const next = new URLSearchParams(before);
        for (const [name, value] of Object.entries(changes)) {
          if (value) {
            next.set(name, value);
          } else {
            next.delete(name);
          }
        }
        return next;
      },
      { replace: true, state: { filtering: true } },
    );

  useEffect(() => {
    void dispatch(fetchUsers());
    auditClient.getAuditSettings({}).then(
      ({ settings }) => setOptions(settings ?? null),
      (failure: unknown) => setOptionsError(errorMessage(failure)),
    );
  }, [dispatch]);

  const person = users?.find(({ id }) => id === filters.who);
  const when = decodeTime(filters.when);
  const older = entries?.older;

  return (
    <Stack maw={900} gap="sm">
      <Group justify="space-between" wrap="nowrap" align="flex-start">
        <Text size="sm" c="dimmed" mt={6}>
          {options && status(options)}
        </Text>
        <Button variant="default" flex="none" disabled={!options} onClick={() => setChoosing(true)}>
          Options
        </Button>
      </Group>
      {optionsError && <Callout kind="error">{optionsError}</Callout>}

      <Group gap="xs" role="group" aria-label="Filters">
        <Select
          size="xs"
          aria-label="Who"
          placeholder="Anyone"
          data={(users ?? []).map(({ id, name, email }) => ({ value: id, label: name ? `${name} (${email})` : email }))}
          value={filters.who || null}
          onChange={(who) => set({ who: who ?? '', about: '' })}
          searchable
          clearable
          nothingFoundMessage="Nobody by that name"
          w={210}
          comboboxProps={{ width: 280, position: 'bottom-start' }}
        />
        <Select
          size="xs"
          aria-label="What"
          placeholder="Everything"
          data={Object.entries(kinds).map(([value, { label }]) => ({ value, label }))}
          value={filters.kind || null}
          onChange={(kind) => set({ kind: kind ?? '' })}
          clearable
          w={180}
        />
        <WhenFilter value={when} onChange={(value) => set({ when: value && value.kind !== 'all' ? encodeTime(value) : '' })} />
        <SearchField initial={filters.search} onSearch={(q) => set({ q })} />
      </Group>
      {filters.who && (
        <Switch
          size="xs"
          label={`Include what others did to ${person?.name || 'them'}`}
          checked={filters.about}
          onChange={(event) => set({ about: event.currentTarget.checked ? 'yes' : '' })}
        />
      )}

      {!entries ? (
        <Loader size="sm" aria-label="Loading the audit log" />
      ) : entries.error ? (
        <Callout kind="error" title="Can’t load the audit log">
          <Stack align="flex-start" gap="xs">
            {entries.error}
            <Button size="xs" variant="default" onClick={reload}>
              Try again
            </Button>
          </Stack>
        </Callout>
      ) : (
        // What was found last stays, faded, until what's asked for now arrives.
        <Box aria-busy={!current} opacity={current ? 1 : 0.5}>
          {entries.events.length === 0 ? (
            <Stack align="center" gap="xs" py="xl">
              <Text fw={500}>{filtered ? 'Nothing matches' : options?.enabled === false ? 'The audit log is off' : 'Nothing yet'}</Text>
              {filtered && (
                // Another visit, without any.
                <Button size="xs" variant="default" onClick={() => setParams({}, { replace: true })}>
                  Clear filters
                </Button>
              )}
            </Stack>
          ) : (
            <EntryList events={entries.events} now={now} />
          )}
          {typeof older === 'object' && (
            <Callout kind="error" mt="sm">
              {older.error}
              <Anchor component="button" size="sm" display="block" onClick={() => void loadOlder()}>
                Load again
              </Anchor>
            </Callout>
          )}
          {entries.more && current && older === 'waiting' && <End key={entries.events.length} onReached={() => void loadOlder()} />}
          {older === 'loading' && <Loader size="xs" mx="auto" my="sm" display="block" aria-label="Loading older entries" />}
        </Box>
      )}

      {choosing && options && (
        <OptionsDialog
          options={options}
          onClose={() => setChoosing(false)}
          onSaved={(saved) => {
            setOptions(saved);
            setChoosing(false);
            // The change is in the log itself.
            reload();
          }}
        />
      )}
    </Stack>
  );
}

/** Says what's being recorded, in a line. */
function status({ enabled, recordQueries, keepDays }: Options) {
  const kept = `Kept for ${keepDays.toLocaleString()} days.`;
  if (!enabled) {
    return `The audit log is off, so nothing is being recorded. ${kept}`;
  }
  return recordQueries ? `Recording activity and every query. ${kept}` : `Recording activity. Queries aren’t recorded. ${kept}`;
}

type Period = ReturnType<typeof decodeTime>;

function WhenFilter({ value, onChange }: { value: Period; onChange: (value: Period) => void }) {
  const [opened, setOpened] = useState(false);
  const label = value ? describeTime(value) : 'Any time';
  return (
    <Popover opened={opened} onChange={setOpened} position="bottom-start" trapFocus>
      <Button.Group>
        <Popover.Target>
          <Button
            size="xs"
            variant={value ? 'light' : 'default'}
            fw={400}
            aria-label={`When: ${label}`}
            onClick={() => setOpened(!opened)}
          >
            {label}
          </Button>
        </Popover.Target>
        {value && <ClearHalf tooltip="Any time" label="Clear the dates" onClear={() => onChange(null)} />}
      </Button.Group>
      <Popover.Dropdown>
        <TimePicker
          value={value ?? { kind: 'all' }}
          onChange={(period) => {
            setOpened(false);
            onChange(period);
          }}
        />
      </Popover.Dropdown>
    </Popover>
  );
}

function SearchField({ initial, onSearch }: { initial: string; onSearch: (text: string) => void }) {
  const [text, setText] = useState(initial);
  const searched = useRef(initial);
  const search = useRef(onSearch);
  useEffect(() => {
    search.current = onSearch;
  });
  useEffect(() => {
    const timer = setTimeout(() => {
      if (text.trim() !== searched.current) {
        searched.current = text.trim();
        search.current(searched.current);
      }
    }, typingPause);
    return () => clearTimeout(timer);
  }, [text]);
  return (
    <TextInput
      size="xs"
      type="search"
      aria-label="Search the audit log"
      placeholder="Search names, addresses, and SQL"
      leftSection={<SearchIcon />}
      maxLength={200}
      value={text}
      onChange={(event) => setText(event.currentTarget.value)}
      flex={1}
      miw={220}
    />
  );
}

/** Below the last entry: loads older ones as it comes near. */
function End({ onReached }: { onReached: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const reached = useRef(onReached);
  useEffect(() => {
    reached.current = onReached;
  });
  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          reached.current();
        }
      },
      { rootMargin: '0px 0px 400px' },
    );
    if (ref.current) {
      observer.observe(ref.current);
    }
    return () => observer.disconnect();
  }, []);
  return <div ref={ref} style={{ height: 1 }} />;
}
