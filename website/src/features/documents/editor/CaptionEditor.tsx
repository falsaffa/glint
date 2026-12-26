import { Box, Paper } from '@mantine/core';
import { RichTextEditor } from '@mantine/tiptap';
import { EditorContent, useEditor, useEditorState } from '@tiptap/react';
import { useEffect, useRef } from 'react';

import { asOneParagraph } from './caption';
import { captionExtensions } from './extensions';
import { LinkControl } from './LinkControl';

/**
 * A figure's caption, written in place, in an editor of its own with only
 * what a caption can hold: bold, italic, code, and links, on one paragraph.
 * Its buttons float above it while it's being written. An empty one says
 * "Add a caption". It's there only while the figure's Caption is on.
 */
export function CaptionEditor({
  documentId,
  caption,
  onChange,
  autoFocus = false,
}: {
  documentId: string;
  caption: string;
  onChange: (caption: string) => void;
  /** Whether to write in it at once, as when Caption was just turned on. */
  autoFocus?: boolean;
}) {
  /** What this editor last wrote, so that a change from elsewhere, such as undo, can be told apart. */
  const written = useRef(caption);
  const change = useRef(onChange);
  useEffect(() => {
    change.current = onChange;
  }, [onChange]);

  const editor = useEditor({
    extensions: captionExtensions,
    content: asOneParagraph(caption),
    contentType: 'markdown',
    immediatelyRender: true,
    shouldRerenderOnTransaction: false,
    editorProps: {
      attributes: { class: 'glint-caption-text', role: 'textbox', 'aria-label': 'Caption' },
      handleKeyDown: (view, event) => {
        if (event.key === 'Escape') {
          view.dom.blur();
          return true;
        }
        return false;
      },
    },
    onUpdate: ({ editor: e }) => {
      written.current = e.isEmpty ? '' : e.getMarkdown().trim();
      change.current(written.current);
    },
  });

  useEffect(() => {
    if (editor && caption !== written.current) {
      written.current = caption;
      editor.commands.setContent(asOneParagraph(caption), { contentType: 'markdown', emitUpdate: false });
    }
  }, [editor, caption]);

  useEffect(() => {
    if (editor && autoFocus) {
      editor.commands.focus('end');
    }
  }, [editor, autoFocus]);

  const focused =
    useEditorState({ editor, selector: ({ editor: e }) => e?.isFocused ?? false }) ?? false;

  return (
    <RichTextEditor
      editor={editor}
      variant="subtle"
      withTypographyStyles={false}
      className="glint-caption"
      data-focused={focused}
      styles={{ root: { border: 0, backgroundColor: 'transparent' } }}
    >
      <Paper withBorder shadow="sm" p={2} className="glint-caption-tools glint-card">
        <RichTextEditor.Toolbar style={{ border: 0, padding: 0, backgroundColor: 'transparent' }}>
          <RichTextEditor.ControlsGroup>
            <RichTextEditor.Bold />
            <RichTextEditor.Italic />
            <RichTextEditor.Code />
            <LinkControl documentId={documentId} />
          </RichTextEditor.ControlsGroup>
        </RichTextEditor.Toolbar>
      </Paper>
      <Box>
        <EditorContent editor={editor} />
      </Box>
    </RichTextEditor>
  );
}
