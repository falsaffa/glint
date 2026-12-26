import { Button, Card, Group, Stack, Text, Textarea, TextInput } from '@mantine/core';
import { useState } from 'react';

import { errorMessage } from '../../api/errors';
import { PickItemDialog } from '../folders/PickItemDialog';
import { CantAttach, copyToAttach, kindLabels, whatItIs, type AttachedKind, type AttachmentDraft } from './attachments';
import { newKey } from './draft';

interface Props {
  attachments: AttachmentDraft[];
  onChange: (attachments: AttachmentDraft[]) => void;
  /** Whether the user can query a database, which attaching needs. */
  canAttach: boolean;
  /** Whether the entry is only the user's, rather than for everyone. */
  own: boolean;
  /** Opens what one holds, to change it. It returns why it couldn't, or null. */
  onEdit: (attachment: AttachmentDraft) => Promise<string | null>;
}

/** Charts, dashboards, and documents that show what an entry means. They're the entry's own copies. */
export function AttachmentFields({ attachments, onChange, canAttach, own, onEdit }: Props) {
  const [picking, setPicking] = useState<AttachedKind | null>(null);
  const [opening, setOpening] = useState<number | null>(null);
  const [failure, setFailure] = useState<{ key: number; message: string } | null>(null);

  if (!canAttach && attachments.length === 0) {
    return null;
  }
  const set = (key: number, part: Partial<AttachmentDraft>) =>
    onChange(attachments.map((a) => (a.key === key ? { ...a, ...part } : a)));
  const edit = async (attachment: AttachmentDraft) => {
    setOpening(attachment.key);
    setFailure(null);
    const message = await onEdit(attachment);
    // Once it's open, the editor has taken the form's place.
    if (message !== null) {
      setOpening(null);
      setFailure({ key: attachment.key, message });
    }
  };

  return (
    <Stack gap="sm" role="group" aria-label="Attached">
      <div>
        <Text size="sm" fw={500}>
          Attached
        </Text>
        <Text size="xs" c="dimmed">
          Optional. Charts, dashboards, and documents that show what it means. The entry keeps its own copies, which
          change only here.
          {!own && ' Whoever can query a chart’s database sees it, and everyone sees any text and images, whichever folder they came from.'}
        </Text>
      </div>
      {attachments.map((attachment) => {
        const { key, kind, name, description, titles } = attachment;
        const called = name.trim() || `Untitled ${kind}`;
        return (
          <Card key={key} withBorder component="fieldset" aria-label={called} m={0}>
            <Stack gap="sm">
              <Group justify="space-between" wrap="nowrap" align="flex-start">
                <Text size="sm" c="dimmed" lineClamp={2}>
                  {whatItIs(kind, titles)}
                </Text>
                <Group gap="xs" wrap="nowrap">
                  <Button
                    size="xs"
                    variant="subtle"
                    color="red"
                    aria-label={`Remove ${called}`}
                    onClick={() => onChange(attachments.filter((a) => a.key !== key))}
                  >
                    Remove
                  </Button>
                  {canAttach && (
                    <Button
                      size="xs"
                      variant="default"
                      aria-label={`Edit ${kind} ${called}`}
                      loading={opening === key}
                      onClick={() => void edit(attachment)}
                    >
                      {`Edit ${kind}`}
                    </Button>
                  )}
                </Group>
              </Group>
              <TextInput
                label={`${kindLabels[kind]} name`}
                value={name}
                maxLength={100}
                error={!name.trim() && 'Give it a name.'}
                onChange={(event) => set(key, { name: event.currentTarget.value })}
              />
              <Textarea
                label="What to notice"
                placeholder="Optional"
                value={description}
                maxLength={1000}
                autosize
                minRows={1}
                onChange={(event) => set(key, { description: event.currentTarget.value })}
              />
              {failure?.key === key && (
                <Text size="sm" c="red" role="alert">
                  {failure.message}
                </Text>
              )}
            </Stack>
          </Card>
        );
      })}
      {canAttach && (
        <Group gap="xs">
          <Button variant="default" size="xs" onClick={() => setPicking('chart')}>
            Attach a chart
          </Button>
          <Button variant="default" size="xs" onClick={() => setPicking('dashboard')}>
            Attach a dashboard
          </Button>
          <Button variant="default" size="xs" onClick={() => setPicking('document')}>
            Attach a document
          </Button>
        </Group>
      )}
      {picking && (
        <PickItemDialog
          kind={picking}
          title={`Attach a ${picking}`}
          about={`The entry gets its own copy, as the ${picking} is now. Changing or deleting the original won’t change the copy.${picking === 'document' ? ' Charts that it links to are copied too.' : ''}`}
          onPick={async (id) => {
            try {
              const copied = await copyToAttach(picking, id);
              onChange([...attachments, { ...copied, key: newKey() }]);
              return null;
            } catch (error) {
              return error instanceof CantAttach ? error.message : errorMessage(error);
            }
          }}
          onClose={() => setPicking(null)}
        />
      )}
    </Stack>
  );
}
