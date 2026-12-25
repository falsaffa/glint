import { Group, Paper, Stack, Table, Text, UnstyledButton } from '@mantine/core';
import { Link } from 'react-router';

import { SuggestionStatus, type Suggestion } from '../../gen/glint/v1/suggestion_pb';
import { entryTypes, type EntryType } from './entries';
import { dayOf, statuses, suggestionPath, whatItDoes, whose } from './suggestions';

interface Props {
  suggestions: Suggestion[];
  label: string;
  /** Whether they're the user's own, which say what became of each. */
  own: boolean;
}

/** Suggestions, each a link to its page. */
export function SuggestionList({ suggestions, label, own }: Props) {
  if (suggestions.length === 0) {
    return (
      <Paper withBorder radius="md" p="xl">
        <Stack align="center" gap={4} ta="center">
          <Text fw={500}>Nothing to review</Text>
          <Text size="sm" c="dimmed" maw={460}>
            When someone suggests a change to the organization’s context, or their AI app does for them, it waits here for
            an admin.
          </Text>
        </Stack>
      </Paper>
    );
  }
  return (
    <Paper withBorder radius="md" p={6}>
      <Table verticalSpacing="sm" aria-label={label}>
        <Table.Tbody>
          {suggestions.map((suggestion) => (
            <Table.Tr key={suggestion.id} className="glint-lift-row">
              <Table.Td p={0}>
                <UnstyledButton component={Link} to={suggestionPath(suggestion.id)} display="block" p="sm">
                  <Group justify="space-between" wrap="nowrap" align="flex-start">
                    <div style={{ minWidth: 0 }}>
                      <Text size="sm" fw={600} style={{ overflowWrap: 'anywhere' }}>
                        {whatItDoes(suggestion)}
                      </Text>
                      <Text size="sm" lineClamp={2} style={{ overflowWrap: 'anywhere' }}>
                        {suggestion.reason}
                      </Text>
                      <Text size="xs" c="dimmed">
                        {entryTypes[suggestion.type as EntryType]?.label} · {whose(suggestion)} · {dayOf(suggestion.suggestedAt)}
                      </Text>
                    </div>
                    {own && (
                      <Text size="sm" c={suggestion.status === SuggestionStatus.OPEN ? 'dimmed' : undefined}>
                        {statuses[suggestion.status]}
                      </Text>
                    )}
                  </Group>
                </UnstyledButton>
              </Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Paper>
  );
}
