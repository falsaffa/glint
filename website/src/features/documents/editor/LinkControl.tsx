import { Button, Group, Popover, Stack, Text, TextInput } from '@mantine/core';
import { RichTextEditor, useRichTextEditorContext } from '@mantine/tiptap';
import type { Editor } from '@tiptap/core';
import { useEditorState } from '@tiptap/react';
import { useState } from 'react';

import { LinkIcon } from '../../../components/icons';
import { GlintItems, pathOf } from './GlintItems';

/** What reads as an address rather than words to search for. */
const addressPattern = /^(https?:\/\/|mailto:|\/)\S*$/i;
/** example.com, with no scheme, is a web address too. */
const sitePattern = /^[\w-]+(\.[\w-]+)+(\/\S*)?$/;

export function asAddress(text: string): string | null {
  const t = text.trim();
  if (addressPattern.test(t)) {
    return t;
  }
  if (sitePattern.test(t)) {
    return `https://${t}`;
  }
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t)) {
    return `mailto:${t}`;
  }
  return null;
}

/** Links the selected words, or with nothing selected, writes the link's text and links it. */
function applyLink(editor: Editor, href: string, text: string) {
  const chain = editor.chain().focus();
  if (editor.state.selection.empty && !editor.isActive('link')) {
    chain.insertContent({ type: 'text', text, marks: [{ type: 'link', attrs: { href } }] }).run();
  } else {
    chain.extendMarkRange('link').setLink({ href }).run();
  }
}

/**
 * The toolbar's link button. It takes an address, or offers Glint's charts,
 * dashboards, and documents to choose from, so nobody has to copy addresses.
 */
export function LinkControl({ documentId }: { documentId: string }) {
  const { editor } = useRichTextEditorContext();
  const [opened, setOpened] = useState(false);
  const [text, setText] = useState('');
  const active = useEditorState({ editor, selector: ({ editor: e }) => e?.isActive('link') ?? false }) ?? false;
  if (!editor) {
    return null;
  }
  const address = asAddress(text);
  const open = () => {
    setText(active ? String(editor.getAttributes('link').href ?? '') : '');
    setOpened(true);
  };
  const close = () => {
    setOpened(false);
    editor.commands.focus();
  };
  const link = (href: string, words: string) => {
    applyLink(editor, href, words);
    setOpened(false);
  };
  return (
    <Popover opened={opened} onChange={setOpened} position="bottom" width={360} trapFocus>
      <Popover.Target>
        <RichTextEditor.Control
          aria-label="Link"
          title="Link"
          active={active}
          onClick={() => (opened ? close() : open())}
        >
          <LinkIcon size={16} />
        </RichTextEditor.Control>
      </Popover.Target>
      <Popover.Dropdown>
        <Stack gap="xs">
          <TextInput
            data-autofocus
            label="Address, or what to find in Glint"
            placeholder="https://… or a chart’s name"
            value={text}
            onChange={(event) => setText(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && address) {
                event.preventDefault();
                link(address, text.trim());
              }
            }}
          />
          {address ? (
            <Group justify="flex-end">
              <Button size="xs" onClick={() => link(address, text.trim())}>
                Link to {text.trim()}
              </Button>
            </Group>
          ) : (
            <>
              <Text size="xs" c="dimmed">
                Or link to a chart, dashboard, or document:
              </Text>
              <GlintItems text={text} exclude={documentId} onChoose={(item) => link(pathOf(item), item.name)} />
            </>
          )}
          {active && (
            <Group justify="flex-start">
              <Button
                size="xs"
                variant="subtle"
                color="red"
                onClick={() => {
                  editor.chain().focus().extendMarkRange('link').unsetLink().run();
                  setOpened(false);
                }}
              >
                Remove link
              </Button>
            </Group>
          )}
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}
