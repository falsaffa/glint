import { Button, Group, Modal, Stack, Text, Textarea } from '@mantine/core';
import { useState } from 'react';

/** The most an image's description holds, as the server allows. */
export const maxDescription = 1000;

/**
 * Says what an image shows, for people who can't see it, such as those using
 * a screen reader. It starts as the file's name, which seldom says enough.
 */
export function ImageDescription({
  description,
  onSave,
  onClose,
}: {
  description: string;
  onSave: (description: string) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState(description);
  const tidy = text.split(/\s+/).filter(Boolean).join(' ');
  return (
    <Modal opened onClose={onClose} title="Describe the image">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onSave(tidy);
        }}
      >
        <Stack>
          <Text size="sm" c="dimmed">
            Say what it shows, for people who can’t see it, such as those using a screen reader. The caption, under
            the image, is for everyone.
          </Text>
          <Textarea
            data-autofocus
            label="Description"
            autosize
            minRows={2}
            maxLength={maxDescription}
            value={text}
            onChange={(event) => setText(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }}
          />
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit">Save description</Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
