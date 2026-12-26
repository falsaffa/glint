import { Drawer, Group, Pill, Stack, TagsInput, Text } from '@mantine/core';
import { useEffect, useState } from 'react';

import { searchClient } from '../../api/clients';
import { useAppDispatch } from '../../store';
import { documentTagged, type Document } from './documentSlice';

/** As the server allows. */
export const maxTags = 20;
export const maxTagLength = 40;

interface Props {
  document: Document;
  /** Whether the document is being edited, so its tags can change. */
  editing: boolean;
  canEdit: boolean;
  onClose: () => void;
}

/**
 * A document's settings: its tags, which say what it's about for search and AI
 * apps but don't show on the page, and who made it, with which AI app.
 */
export function SettingsPanel({ document: d, editing, canEdit, onClose }: Props) {
  const madeBy = [d.createdBy, d.createdWith && `with ${d.createdWith}`].filter(Boolean).join(', ');
  return (
    <Drawer
      opened
      onClose={onClose}
      position="right"
      title="Settings"
      size="sm"
      closeButtonProps={{ 'aria-label': 'Close settings' }}
    >
      <Stack gap="lg">
        {editing ? (
          <TagEditor tags={d.tags} />
        ) : (
          <Stack gap={6}>
            <Text size="sm" fw={600}>
              Tags
            </Text>
            {d.tags.length > 0 ? (
              <Group gap={6} role="group" aria-label="Tags">
                {d.tags.map((tag) => (
                  <Pill key={tag}>{tag}</Pill>
                ))}
              </Group>
            ) : (
              <Text size="sm" c="dimmed">
                No tags yet.
              </Text>
            )}
            <Text size="xs" c="dimmed">
              {canEdit
                ? 'They say what it’s about, for search and AI apps. Edit the document to change them.'
                : 'They say what it’s about, for search and AI apps.'}
            </Text>
          </Stack>
        )}
        {madeBy && (
          <Stack gap={4}>
            <Text size="sm" fw={600}>
              Made by
            </Text>
            <Text size="sm">{madeBy}</Text>
          </Stack>
        )}
      </Stack>
    </Drawer>
  );
}

/** Tags written while editing, offering those already on documents the person can see. */
function TagEditor({ tags }: { tags: string[] }) {
  const dispatch = useAppDispatch();
  const [offered, setOffered] = useState<string[]>([]);

  useEffect(() => {
    const loading = new AbortController();
    // Only an offer: without it, tags are still written by hand.
    searchClient.listTags({}, { signal: loading.signal }).then(
      ({ tags }) => setOffered(tags.map((t) => t.name)),
      () => {},
    );
    return () => loading.abort();
  }, []);

  const change = (next: string[]) => {
    // A tag already used is written as it is elsewhere, whatever case it's typed in.
    const spelled = next
      .map((tag) => tag.trim())
      .filter(Boolean)
      .map((tag) => offered.find((o) => o.toLowerCase() === tag.toLowerCase()) ?? tag);
    dispatch(documentTagged(spelled.filter((tag, i) => spelled.findIndex((t) => t.toLowerCase() === tag.toLowerCase()) === i)));
  };

  return (
    <TagsInput
      label="Tags"
      description="Words that say what it’s about, for search and AI apps. They don’t show on the page."
      placeholder={tags.length < maxTags ? 'Add a tag' : undefined}
      data={offered}
      value={tags}
      onChange={change}
      maxTags={maxTags}
      maxLength={maxTagLength}
      acceptValueOnBlur
      clearable
      comboboxProps={{ withinPortal: true }}
    />
  );
}
