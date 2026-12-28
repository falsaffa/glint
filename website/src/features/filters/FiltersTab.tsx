import {
  AccordionChevron,
  Badge,
  Button,
  Card,
  Code,
  Collapse,
  Group,
  List,
  Loader,
  MultiSelect,
  ScrollArea,
  Stack,
  Switch,
  Text,
  TextInput,
} from '@mantine/core';
import { useState } from 'react';
import { shallowEqual } from 'react-redux';

import { Callout } from '../../components/Callout';
import { useAppDispatch, useAppSelector, useAppStore, type RootState } from '../../store';
import {
  filterRenamed,
  filterSwitchedOff,
  filterSwitchedOn,
  filterTargetAssigned,
  type ChartFilter,
  type FoundTarget,
} from '../query/querySlice';
import { useLanguage } from '../query/languages';
import { missingTargets } from './request';
import { columnLabel } from './time';
import { describeChoice, grainName, kindNames } from './value';

export type Highlight = { from: number; to: number }[] | null;

interface Props {
  /** Points out parts of the SQL. */
  onHighlight: (ranges: Highlight) => void;
  /** Runs the query again, after a change to a filter whose value isn't the SQL's own. */
  onRun: () => void;
}

/** The Filters tab: every condition in the SQL that could be a filter above the chart, and a switch for each. */
export function FiltersTab({ onHighlight, onRun }: Props) {
  const store = useAppStore();
  const { list, off, found, finding } = useAppSelector((state) => state.query.filters);
  const sql = useAppSelector((state) => state.query.sql);
  const empty = !sql.trim();
  const { word, conditionExample, grainExample } = useLanguage();
  // While the server reads new SQL, what it found in the last stays.
  const targets = empty ? [] : (found?.targets ?? []);
  const current = found?.sql === sql;

  /** Changes the filters, and runs again if that changes what the query is given. */
  function change(act: () => void) {
    const before = given(store.getState());
    act();
    if (given(store.getState()) !== before) {
      onRun();
    }
  }

  const cards = targets.flatMap((target) => {
    const filter = [...list, ...off].find((f) => f.targets.includes(target.target)) ?? null;
    // One with several conditions is where its first one is.
    const first = filter?.targets.find((t) => targets.some((other) => other.target === t));
    return filter && first !== target.target ? [] : [{ target, filter, on: filter !== null && list.includes(filter) }];
  });
  // Only once the SQL has been read: until then, none of a saved chart's are known to be in it.
  const lost = found ? list.filter((f) => !f.targets.some((t) => targets.some((other) => other.target === t))) : [];

  return (
    <ScrollArea h="100%" type="scroll">
      {/* Room for the focus rings at the edges. */}
      <Stack gap="md" p={2} pr="sm">
        <About looking={finding !== null || (!empty && !current)} />
        {lost.map((filter) => (
          <LostCard key={filter.id} filter={filter} change={change} />
        ))}
        {current && found.unreadable && (
          <Callout kind="warning" p="xs">
            <Text size="sm">{found.unreadable}</Text>
          </Callout>
        )}
        {cards.map(({ target, filter, on }) => (
          <FilterCard
            key={target.target}
            target={target}
            targets={targets}
            filter={filter}
            on={on}
            change={change}
            // Places in SQL that has changed since would point at the wrong text.
            onHighlight={current ? onHighlight : () => onHighlight(null)}
          />
        ))}
        {current && found.skipped && found.skipped.length > 0 && (
          <Stack gap={4} role="list" aria-label="Conditions that can’t be filters">
            {found.skipped.map((skipped) => (
              <Text
                key={`${skipped.place}/${skipped.column}/${skipped.range?.from}`}
                role="listitem"
                size="sm"
                c="dimmed"
                onMouseEnter={() => onHighlight(skipped.range ? [skipped.range] : null)}
                onMouseLeave={() => onHighlight(null)}
              >
                {skipped.reason} It’s in the {skipped.place}.
              </Text>
            ))}
          </Stack>
        )}
        {(empty || (current && !found.unreadable && targets.length === 0)) && (
          <Text size="sm" c="dimmed">
            {empty
              ? `There’s no ${word} yet. Give it a condition`
              : `Glint didn’t find any conditions to filter. Add one to the ${word}`}
            , such as <Code>{conditionExample}</Code>, and it shows here.
            {grainExample && (
              <>
                {' '}
                So does a time grain, such as <Code>{grainExample}</Code>.
              </>
            )}
          </Text>
        )}
      </Stack>
    </ScrollArea>
  );
}

/** The conditions that run with a value of their own, and the value. */
function given({ query: { filters } }: RootState): string {
  return JSON.stringify(filters.list.filter((f) => filters.values[f.id]).map((f) => [f.targets, filters.values[f.id]]));
}

/** What filters are, and how they work for those who ask. */
function About({ looking }: { looking: boolean }) {
  const [opened, setOpened] = useState(false);
  const { word } = useLanguage();
  return (
    <Stack gap="xs">
      <Text size="sm">
        Filters let anyone looking at this chart change a condition in its {word}, such as its dates. Only what they
        see changes, never the chart or its {word}.
      </Text>
      <Group justify="space-between" mih={26}>
        <Button
          variant="light"
          color="gray"
          size="compact-sm"
          onClick={() => setOpened((o) => !o)}
          aria-expanded={opened}
          rightSection={
            <AccordionChevron
              size={14}
              style={{ transform: opened ? 'rotate(180deg)' : undefined, transition: 'transform 150ms ease' }}
            />
          }
        >
          How filters work
        </Button>
        {looking && (
          <Group gap={6}>
            <Loader size={12} aria-hidden />
            <Text size="xs" c="dimmed">
              Looking for conditions…
            </Text>
          </Group>
        )}
      </Group>
      <Collapse expanded={opened}>
        <List size="sm" c="dimmed" spacing={4} pr="xs">
          <List.Item>
            Glint finds conditions in a <Code>WHERE</Code>, <Code>JOIN … ON</Code>, or <Code>HAVING</Code> that compare
            a column with a date, text, a number, or true/false. For another filter, add its condition to the SQL.
          </List.Item>
          <List.Item>
            Glint also finds the SQL’s time grain: the unit it groups time by, as in{' '}
            <Code>date_trunc(&apos;month&apos;, created_at)</Code>. It isn’t a condition, but it works the same way,
            and lets people see the chart by another unit, from second to year.
          </List.Item>
          <List.Item>Switch one on, and it shows above the chart, starting with the value in the SQL.</List.Item>
          <List.Item>On a dashboard, one dashboard filter can change the filters of several charts.</List.Item>
        </List>
      </Collapse>
    </Stack>
  );
}

interface FilterCardProps {
  /** The condition the card is for: its filter's first one, if it has a filter. */
  target: FoundTarget;
  /** Every condition in the SQL. */
  targets: FoundTarget[];
  /** Its filter, if it's on, or was since the page was opened. */
  filter: ChartFilter | null;
  on: boolean;
  change: (act: () => void) => void;
  onHighlight: (ranges: Highlight) => void;
}

function FilterCard({ target, targets, filter, on, change, onHighlight }: FilterCardProps) {
  const dispatch = useAppDispatch();
  const missing = useAppSelector((state) => missingTargets(state, filter?.targets ?? []), shallowEqual);
  const { word } = useLanguage();
  const point = () =>
    onHighlight(targets.filter((t) => t === target || filter?.targets.includes(t.target)).flatMap((t) => t.ranges));
  const grain = target.kind === 'grain';
  // A filter's conditions are all of one kind.
  const others = targets.filter((t) => t !== target && t.kind === target.kind);
  const chosen = others.filter((t) => filter?.targets.includes(t.target)).map((t) => t.target);

  return (
    <Card
      withBorder
      padding="sm"
      role="group"
      aria-label={`${grain ? 'Time grain of ' : ''}${target.column} in the ${target.place}`}
      onMouseEnter={point}
      onMouseLeave={() => onHighlight(null)}
      onFocus={point}
      onBlur={() => onHighlight(null)}
    >
      <Group gap="sm" wrap="nowrap" align="flex-start" justify="space-between">
        <Stack gap={4} miw={0}>
          <Group gap={6} wrap="nowrap">
            <Text size="sm" fw={600} truncate="end" title={target.column}>
              {target.column}
            </Text>
            <Badge size="xs" variant="light" color="gray" radius="sm" style={{ flexShrink: 0 }}>
              {kindNames[target.kind]}
            </Badge>
          </Group>
          {target.written ? (
            <Text size="sm">
              {grain ? `By ${describeChoice(target.written).toLowerCase()}` : describeChoice(target.written)}
            </Text>
          ) : (
            <Text size="xs" ff="monospace">
              {target.writtenSql}
            </Text>
          )}
          <Text size="xs" c="dimmed">
            In the {target.place}
          </Text>
        </Stack>
        <Switch
          aria-label={`${grain ? 'Change the time grain of' : 'Filter by'} ${target.column} in the ${target.place}`}
          checked={on}
          onChange={() =>
            change(() =>
              dispatch(
                on && filter
                  ? filterSwitchedOff(filter.id)
                  : filterSwitchedOn(target.target, grain ? grainName : columnLabel(target.columnName), target.kind),
              ),
            )
          }
        />
      </Group>
      {on && filter && (
        <Stack gap="xs" mt="sm">
          <NameInput filter={filter} />
          {others.length > 0 && (
            <MultiSelect
              size="xs"
              label="Also changes"
              description={grain ? 'Other time grains that take the same unit' : 'Other conditions that take the same value'}
              placeholder={chosen.length === 0 ? 'Nothing else' : undefined}
              data={others.map((t) => ({ value: t.target, label: `${t.column} · ${t.place}` }))}
              value={chosen}
              onChange={(next) =>
                change(() => {
                  next.filter((t) => !chosen.includes(t)).forEach((t) => dispatch(filterTargetAssigned(t, filter.id)));
                  chosen.filter((t) => !next.includes(t)).forEach((t) => dispatch(filterTargetAssigned(t, null)));
                })
              }
            />
          )}
          {missing.length > 0 && (
            <Group gap="xs" wrap="nowrap">
              <Text size="xs" c="red" flex={1}>
                {missing.length === 1
                  ? `1 of its conditions isn’t in the ${word} any more.`
                  : `${missing.length} of its conditions aren’t in the ${word} any more.`}
              </Text>
              <Button
                size="compact-xs"
                variant="subtle"
                onClick={() => change(() => missing.forEach((t) => dispatch(filterTargetAssigned(t, null))))}
              >
                {missing.length === 1 ? 'Forget it' : 'Forget them'}
              </Button>
            </Group>
          )}
        </Stack>
      )}
    </Card>
  );
}

/** A filter with none of its conditions in the SQL. */
function LostCard({ filter, change }: { filter: ChartFilter; change: FilterCardProps['change'] }) {
  const dispatch = useAppDispatch();
  // Not when the SQL couldn't be read, or hasn't been yet.
  const missing = useAppSelector((state) => missingTargets(state, filter.targets).length > 0);
  const { word } = useLanguage();
  const name = filter.name.trim() || 'Untitled filter';
  return (
    <Card withBorder padding="sm" role="group" aria-label={name}>
      <Group gap="sm" wrap="nowrap" align="flex-start" justify="space-between">
        <Stack gap={4} miw={0}>
          <Text size="sm" fw={600} truncate="end">
            {name}
          </Text>
          {missing && (
            <Text size="xs" c="red">
              Not found in the {word}. Put its conditions back, or switch it off.
            </Text>
          )}
        </Stack>
        <Switch
          aria-label={`Filter ${name}`}
          checked
          onChange={() => change(() => dispatch(filterSwitchedOff(filter.id)))}
        />
      </Group>
      <Stack mt="sm">
        <NameInput filter={filter} />
      </Stack>
    </Card>
  );
}

function NameInput({ filter }: { filter: ChartFilter }) {
  const dispatch = useAppDispatch();
  return (
    <TextInput
      size="xs"
      label="Name"
      value={filter.name}
      placeholder="Untitled filter"
      error={filter.name.trim() ? undefined : 'It needs a name to be saved'}
      onChange={(e) => dispatch(filterRenamed({ id: filter.id, name: e.currentTarget.value }))}
    />
  );
}
