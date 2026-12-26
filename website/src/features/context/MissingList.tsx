import { Anchor, Button, Group, Modal, Paper, Select, Stack, Table, Text } from '@mantine/core';
import { Fragment, useState } from 'react';
import { Link } from 'react-router';

import { contextClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { Callout } from '../../components/Callout';
import { ContextType, type ContextSummary, type MissingWord } from '../../gen/glint/v1/context_pb';
import { defineWordPath, entryTypes, nameOf, type ConnectionNames, type EntryType } from './entries';

interface Props {
  words: MissingWord[];
  /** The organization's entries, which a word can be another name for. */
  definitions: ContextSummary[];
  names: ConnectionNames;
  /** After a word was dealt with, which can take others off the list too. */
  onDone: () => void;
}

/** Words that AI apps looked up and nobody has defined, those that most people asked about first. For admins. */
export function MissingList({ words, definitions, names, onDone }: Props) {
  const [naming, setNaming] = useState<MissingWord | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const dismiss = async (word: string) => {
    setBusy(true);
    setError(null);
    try {
      await contextClient.dismissMissingWord({ word });
      onDone();
    } catch (problem) {
      setError(errorMessage(problem));
    }
    setBusy(false);
  };
  return (
    <>
      <Text size="sm" c="dimmed">
        Words that AI apps looked up at least twice in the last 90 days, and that the organization hasn’t defined. Each app
        had to assume what they mean.
      </Text>
      {error && (
        <Callout kind="error" title="That didn’t work">
          {error}
        </Callout>
      )}
      {words.length === 0 ? (
        <Text size="sm">Nothing is missing.</Text>
      ) : (
        <Paper withBorder radius="md" p={6}>
          <Table verticalSpacing="sm" aria-label="Missing">
            <Table.Tbody>
              {words.map((missing) => {
                const { word, connectionId } = missing;
                return (
                  <Table.Tr key={`${connectionId} ${word}`}>
                    <Table.Td>
                      <Group justify="space-between" gap="sm">
                        <div style={{ flex: '1 1 260px', minWidth: 0 }}>
                          <Text size="sm" fw={600} style={{ overflowWrap: 'anywhere' }}>
                            {word}
                          </Text>
                          <Text size="sm" c="dimmed">
                            {connectionId && `${nameOf(names, connectionId)} · `}
                            {lookedUp(missing)}
                          </Text>
                          <Own entries={missing.own} />
                        </div>
                        <Group gap={4}>
                          <Button component={Link} to={defineWordPath(word, connectionId)} size="xs" variant="light" aria-label={`Define ${word}`}>
                            Define
                          </Button>
                          {choices(definitions, connectionId).length > 0 && (
                            <Button size="xs" variant="subtle" aria-label={`${word} is the same as…`} onClick={() => setNaming(missing)}>
                              Same as…
                            </Button>
                          )}
                          <Button
                            size="xs"
                            variant="subtle"
                            color="gray"
                            disabled={busy}
                            aria-label={`${word} is not needed`}
                            onClick={() => void dismiss(word)}
                          >
                            Not needed
                          </Button>
                        </Group>
                      </Group>
                    </Table.Td>
                  </Table.Tr>
                );
              })}
            </Table.Tbody>
          </Table>
        </Paper>
      )}
      {naming && (
        <SameAs
          missing={naming}
          definitions={choices(definitions, naming.connectionId)}
          onClose={() => setNaming(null)}
          onDone={() => {
            setNaming(null);
            onDone();
          }}
        />
      )}
    </>
  );
}

const lookedUp = ({ times, people }: MissingWord) =>
  `Looked up ${times.toLocaleString()} times by ${people === 1 ? '1 person' : `${people.toLocaleString()} people`}`;

/** The definitions that a word on a connection can be another name for. */
const choices = (definitions: ContextSummary[], connectionId: string) =>
  definitions.filter(
    ({ type, everywhere, connectionIds }) =>
      (type === ContextType.GLOSSARY || type === ContextType.SEGMENT || type === ContextType.METRIC) &&
      (!connectionId || everywhere || connectionIds.includes(connectionId)),
  );

/** Who has defined it for themselves. Each opens, and can be added for everyone there. */
function Own({ entries }: { entries: ContextSummary[] }) {
  if (entries.length === 0) {
    return null;
  }
  return (
    <Text size="sm" c="dimmed">
      Defined only for themselves by{' '}
      {entries.map(({ id, owner }, i) => (
        <Fragment key={id}>
          {i > 0 && ', '}
          <Anchor component={Link} to={`/context/${id}`} inherit>
            {owner}
          </Anchor>
        </Fragment>
      ))}
    </Text>
  );
}

/** Makes a word another name of something that's defined. */
function SameAs({ missing: { word }, definitions, onClose, onDone }: {
  missing: MissingWord;
  definitions: ContextSummary[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [id, setId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const chosen = definitions.find((entry) => entry.id === id);
  const save = async () => {
    if (!chosen) {
      setError('Choose what it’s the same as.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      // As it is now, with its SQL, since saving takes the whole entry.
      const { entries } = await contextClient.getContext({ ids: [chosen.id] });
      const [found] = entries;
      if (!found?.entry) {
        setError('It doesn’t exist any more. Someone may have deleted it.');
        setBusy(false);
        return;
      }
      await contextClient.updateContext({
        id: chosen.id,
        version: found.version,
        input: { ...found.entry, otherNames: [...found.entry.otherNames, word] },
        reason: `People also call it “${word}”`,
      });
      onDone();
    } catch (problem) {
      setError(errorMessage(problem));
      setBusy(false);
    }
  };
  return (
    <Modal opened onClose={onClose} title={`What is “${word}” the same as?`}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <Stack>
          <Select
            label="Definition"
            description={`It gets “${word}” as another name, everywhere it applies.`}
            placeholder="Choose one"
            data={definitions.map((entry) => ({ value: entry.id, label: `${entry.name} (${entryTypes[entry.type as EntryType].label})` }))}
            value={id}
            onChange={(next) => {
              setId(next);
              setError(null);
            }}
            error={error}
            searchable
            nothingFoundMessage="Nothing has this name"
            data-autofocus
          />
          {chosen && (
            <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
              {chosen.meaning}
            </Text>
          )}
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={busy}>
              Add the name
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
