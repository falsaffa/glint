import {
  Box,
  Button,
  Chip,
  Group,
  Kbd,
  Loader,
  Stack,
  Text,
  TextInput,
  UnstyledButton,
  VisuallyHidden,
} from '@mantine/core';
import { createElement, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Link, useNavigate } from 'react-router';

import { Callout } from '../../components/Callout';
import { SearchIcon } from '../../components/icons';
import { SearchKind, type SearchResult } from '../../gen/glint/v1/search_pb';
import { CreatorFilter } from './CreatorFilter';
import { kinds, type Kind } from './kinds';
import { Marked } from './Marked';
import { useSearch } from './useSearch';

const addressOf = ({ kind, id }: SearchResult) => `${kinds[kind as Kind].path}/${id}`;
const resultId = (index: number) => `glint-search-result-${index}`;
const kindList = (Object.keys(kinds).map(Number) as Kind[]).sort((a, b) => a - b);

/** What's in the search dialog. It's made anew each time the dialog opens, so nothing is left from the last search. */
export function SearchPanel({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [chosenKinds, setChosenKinds] = useState<Kind[]>([]);
  const [createdBy, setCreatedBy] = useState<string | null>(null);
  const { found, current, retry } = useSearch(query, { kinds: chosenKinds, createdBy });
  // The chosen result. New results start again from the first.
  const [choice, setChoice] = useState({ key: '', index: 0 });
  // Enter was pressed before the results for what's typed had arrived.
  const openFirst = useRef(false);
  const filtered = chosenKinds.length > 0 || createdBy !== null;
  const results = found?.results ?? [];
  const selected = choice.key === found?.key ? choice.index : 0;

  const choose = (index: number) => {
    if (found) {
      setChoice({ key: found.key, index });
    }
  };

  useEffect(() => {
    if (!found || !current) {
      return;
    }
    const [first] = found.results;
    if (openFirst.current && first) {
      onClose();
      void navigate(addressOf(first));
    }
    openFirst.current = false;
  }, [found, current, navigate, onClose]);

  const onKeyDown = (event: KeyboardEvent) => {
    // Enter and the arrows also choose what an input method for, say, Japanese suggests.
    if (event.nativeEvent.isComposing) {
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      const result = results[selected];
      if (!current) {
        openFirst.current = true;
      } else if (result) {
        onClose();
        void navigate(addressOf(result));
      }
      return;
    }
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (step !== 0 && results.length > 0) {
      event.preventDefault();
      const next = (selected + step + results.length) % results.length;
      choose(next);
      document.getElementById(resultId(next))?.scrollIntoView({ block: 'nearest' });
    }
  };

  const clearFilters = () => {
    setChosenKinds([]);
    setCreatedBy(null);
  };

  return (
    <>
      <TextInput
        data-autofocus
        variant="unstyled"
        size="lg"
        aria-label="Search"
        placeholder="Search charts, dashboards, folders, and context"
        leftSection={<SearchIcon size={18} />}
        leftSectionWidth={48}
        maxLength={200}
        autoComplete="off"
        role="combobox"
        aria-expanded={results.length > 0}
        aria-controls="glint-search-results"
        aria-activedescendant={results[selected] ? resultId(selected) : undefined}
        value={query}
        onChange={(event) => {
          openFirst.current = false;
          setQuery(event.currentTarget.value);
        }}
        onKeyDown={onKeyDown}
      />
      <Group className="glint-search-filters" justify="space-between" gap="xs">
        <Chip.Group multiple value={chosenKinds.map(String)} onChange={(value) => setChosenKinds(value.map(Number) as Kind[])}>
          <Group gap={6} role="group" aria-label="Kind">
            {kindList.map((kind) => (
              <Chip key={kind} value={String(kind)} size="xs">
                {kinds[kind].plural}
              </Chip>
            ))}
          </Group>
        </Chip.Group>
        <CreatorFilter value={createdBy} onChange={setCreatedBy} />
      </Group>

      <Box id="glint-search-results" className="glint-search-results" role="listbox" aria-label="Results">
        {!found ? (
          <Group justify="center" p="lg">
            <Loader size="sm" aria-label="Searching" />
          </Group>
        ) : found.error ? (
          <Callout kind="error" title="The search didn’t work" m="xs">
            <Stack align="flex-start" gap="xs">
              {found.error}
              <Button size="xs" variant="default" onClick={retry}>
                Try again
              </Button>
            </Stack>
          </Callout>
        ) : results.length === 0 ? (
          <Stack align="center" gap="xs" p="lg">
            <Text size="sm" c="dimmed" ta="center" style={{ overflowWrap: 'anywhere' }}>
              {query.trim() ? `Nothing found for “${query.trim()}”.` : 'Nothing here yet.'}
            </Text>
            {filtered && (
              <Button size="xs" variant="default" onClick={clearFilters}>
                Clear filters
              </Button>
            )}
          </Stack>
        ) : (
          <>
            {found.heading && (
              <Text size="xs" fw={500} c="dimmed" px={10} pt={6} pb={4}>
                {found.heading}
              </Text>
            )}
            {results.map((result, index) => (
              <UnstyledButton
                key={`${result.kind}:${result.id}`}
                id={resultId(index)}
                component={Link}
                to={addressOf(result)}
                role="option"
                aria-selected={index === selected}
                className="glint-search-result"
                data-selected={index === selected || undefined}
                // Not reached with Tab: the arrow keys choose from the text box.
                tabIndex={-1}
                // One highlight, whether it's moved by the mouse or the keys.
                onMouseMove={() => index !== selected && choose(index)}
                onClick={(event) => {
                  if (!event.metaKey && !event.ctrlKey && !event.shiftKey) {
                    onClose();
                  }
                }}
              >
                <Result result={result} />
              </UnstyledButton>
            ))}
          </>
        )}
      </Box>

      <Box className="glint-search-footer">
        <Group justify="space-between" gap="xs" wrap="nowrap">
          <Text size="xs" c="dimmed" role="status">
            {found && !found.error && !found.heading && results.length > 0 && countOf(results.length, found.total)}
          </Text>
          <Group gap="sm" wrap="nowrap" className="glint-search-keys" aria-hidden>
            <KeyHint keys="↑↓">Choose</KeyHint>
            <KeyHint keys="↵">Open</KeyHint>
            <KeyHint keys="Esc">Close</KeyHint>
          </Group>
        </Group>
      </Box>
    </>
  );
}

const countOf = (shown: number, total: number) =>
  total > shown
    ? `The best ${shown} of ${total}. Type more to narrow them down.`
    : `${total} ${total === 1 ? 'result' : 'results'}`;

function KeyHint({ keys, children }: { keys: string; children: string }) {
  return (
    <Group gap={4} wrap="nowrap">
      <Kbd size="xs">{keys}</Kbd>
      <Text size="xs" c="dimmed">
        {children}
      </Text>
    </Group>
  );
}

/** One result: its name and where it is, and why it matched if the name doesn't say. */
function Result({ result }: { result: SearchResult }) {
  const {
    kind,
    name,
    chartType,
    folderPath,
    createdBy,
    descriptionMatch,
    chartMatch,
    moreChartMatches,
    textMatch,
    tagMatch,
    matchedText,
  } = result;
  const { label, iconOf } = kinds[kind as Kind];
  return (
    <Group gap="sm" wrap="nowrap" w="100%" align="flex-start">
      <Text component="span" c="dimmed" pt={2} style={{ display: 'flex' }}>
        {createElement(iconOf(chartType), { size: 18 })}
      </Text>
      <VisuallyHidden>{label}</VisuallyHidden>
      <span style={{ flex: 1, minWidth: 0 }}>
        <Text component="span" display="block" size="sm" fw={500} truncate title={name}>
          <Marked text={name} pieces={matchedText} />
        </Text>
        {folderPath.length > 0 && (
          <Text component="span" display="block" size="xs" c="dimmed" truncate>
            {folderPath.join(' › ')}
          </Text>
        )}
        {chartMatch && (
          <Text component="span" display="block" size="xs" truncate>
            {kind === SearchKind.CONTEXT ? 'Also called “' : 'Has the chart “'}
            <Marked text={chartMatch} pieces={matchedText} />”{moreChartMatches > 0 && ` and ${moreChartMatches} more`}
          </Text>
        )}
        {descriptionMatch && (
          <Text component="span" display="block" size="xs" truncate>
            <Marked text={descriptionMatch} pieces={matchedText} />
          </Text>
        )}
        {tagMatch && (
          <Text component="span" display="block" size="xs" truncate>
            Tagged “<Marked text={tagMatch} pieces={matchedText} />”
          </Text>
        )}
        {textMatch && (
          <Text component="span" display="block" size="xs" truncate>
            <Marked text={textMatch} pieces={matchedText} />
          </Text>
        )}
      </span>
      {createdBy && (
        <Text component="span" size="xs" c="dimmed" maw={140} pt={2} truncate title={`Created by ${createdBy}`}>
          <VisuallyHidden>Created by </VisuallyHidden>
          {createdBy}
        </Text>
      )}
    </Group>
  );
}
