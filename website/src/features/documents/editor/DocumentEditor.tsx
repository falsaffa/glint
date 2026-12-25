import '@mantine/tiptap/styles.css';
import './editor.css';

import { ActionIcon, Alert, Box, Button, Group, Loader, Menu, Modal, Portal, Stack, Text, TextInput } from '@mantine/core';
import { RichTextEditor, type RichTextEditorLabels } from '@mantine/tiptap';
import { Editor, Extension } from '@tiptap/core';
import { Placeholder } from '@tiptap/extensions';
import { Plugin } from '@tiptap/pm/state';
import { EditorContent, ReactNodeViewRenderer, useEditor, useEditorState } from '@tiptap/react';
import { useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { useNavigate } from 'react-router';

import type { SearchResult } from '../../../gen/glint/v1/search_pb';
import { chartClient } from '../../../api/clients';
import { errorMessage } from '../../../api/errors';
import { useAppStore } from '../../../store';
import { CopyChartDialog, type CopyFrom } from '../CopyChartDialog';
import {
  filtersFromMessage,
  maxCharts,
  newRow,
  pendingChart,
  startingAtPeriod,
  type Block,
  type DocumentChart,
  type LinkTarget,
} from '../documentSlice';
import { rowWidth } from '../FigureRow';
import { fromContent, markdownIO, toContent } from './blocks';
import { LinkView, RowView } from './BlockViews';
import { ChartActionsContext, type ChartActions } from './chartActions';
import { textExtensions } from './extensions';
import { GlintItems, targetKinds } from './GlintItems';
import { LinkControl } from './LinkControl';
import { LinkNode, RowNode } from './nodes';
import {
  addBeside,
  changeEveryChart,
  chartCount,
  emptyLineAt,
  insertBlock,
  moveBlock,
  rowPos,
  selectedBlock,
  writeAtEnd,
} from './operations';

const labels: Partial<RichTextEditorLabels> = {
  h1ControlLabel: 'Heading',
  h2ControlLabel: 'Subheading',
  h3ControlLabel: 'Small heading',
  boldControlLabel: 'Bold',
  italicControlLabel: 'Italic',
  strikeControlLabel: 'Strikethrough',
  codeControlLabel: 'Inline code',
  bulletListControlLabel: 'Bulleted list',
  orderedListControlLabel: 'Numbered list',
  tasksControlLabel: 'Checklist',
  blockquoteControlLabel: 'Quote',
  codeBlockControlLabel: 'Code block',
  tableInsertControlLabel: 'Table',
  hrControlLabel: 'Line across',
  undoControlLabel: 'Undo',
  redoControlLabel: 'Redo',
};

/** The blocks as the editor's content, read with an editor of their own, so that the real one starts with nothing to undo. */
function startingContent(blocks: Block[]) {
  const reader = new Editor({ extensions: textExtensions });
  try {
    return toContent(blocks, markdownIO(reader));
  } finally {
    reader.destroy();
  }
}

/** Moves the selected block, as its handle's arrow keys do. */
function moveSelected(editor: Editor, by: -1 | 1) {
  const pos = selectedBlock(editor);
  if (pos === null) {
    return false;
  }
  moveBlock(editor, pos, by);
  return true;
}

/** Said by the editor when a slash is typed on an empty line, with where it is. */
const slashTyped = 'glint-slash';

/** Text that reads as Markdown, such as a list or a heading copied from a chat. */
const markdownPattern = /^(#{1,6}\s|\s*[-*+]\s|\s*\d+[.)]\s|>\s|\|.*\||```)|\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\)/m;

/**
 * A slash typed on an empty line opens the Insert menu there, and Alt with an
 * arrow moves the selected block. Markdown pasted as plain text is read as
 * Markdown, so it keeps its headings, lists, and links; other text and HTML
 * paste as ProseMirror has them, keeping only what the document can hold.
 */
const BlockKeys = Extension.create({
  name: 'glintBlockKeys',
  addKeyboardShortcuts() {
    return {
      'Alt-ArrowUp': () => moveSelected(this.editor, -1),
      'Alt-ArrowDown': () => moveSelected(this.editor, 1),
    };
  },
  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          handleTextInput: (view, from, _to, text) => {
            const $from = view.state.doc.resolve(from);
            const emptyLine =
              $from.depth === 1 && $from.parent.type.name === 'paragraph' && $from.parent.content.size === 0;
            if (text === '/' && emptyLine) {
              // Once the slash is in, so that choosing from the menu can take it out.
              setTimeout(() => view.dom.dispatchEvent(new CustomEvent(slashTyped, { detail: from, bubbles: true })));
            }
            return false;
          },
          handlePaste: (view, event) => {
            const data = event.clipboardData;
            const text = data?.getData('text/plain') ?? '';
            const inCode = view.state.selection.$from.parent.type.spec.code;
            if (!data || data.types.includes('text/html') || inCode || !markdownPattern.test(text)) {
              return false;
            }
            const read = this.editor.markdown?.parse(text).content;
            return !!read && this.editor.commands.insertContent(read);
          },
        },
      }),
    ];
  },
});

const extensions = [
  ...textExtensions,
  RowNode.extend({ addNodeView: () => ReactNodeViewRenderer(RowView, { className: 'glint-block' }) }),
  LinkNode.extend({ addNodeView: () => ReactNodeViewRenderer(LinkView, { className: 'glint-block' }) }),
  Placeholder.configure({ placeholder: 'Write here, or type / to insert' }),
  BlockKeys,
];

/** An empty line, where the Insert menu can put something, and where it is on the page. */
interface Line {
  pos: number;
  top: number;
  left: number;
  height: number;
}

function lineAt(editor: Editor | null): Line | null {
  const pos = editor && emptyLineAt(editor);
  const dom = pos === null || !editor ? null : editor.view.nodeDOM(pos);
  if (!(dom instanceof HTMLElement)) {
    return null;
  }
  return { pos: pos!, top: dom.offsetTop, left: dom.offsetLeft, height: dom.offsetHeight };
}

/** Room for the plus sign at a line's left, without covering the text. */
const plusRoom = 36;

interface Props {
  documentId: string;
  /** The body to start from. */
  blocks: Block[];
  /** Each change to the body. */
  onWritten: (blocks: Block[]) => void;
  /** At the end of the toolbar, such as Cancel and Save. */
  actions: ReactNode;
  /** What the page can change in the body from outside it, such as charts' dates for a new period. */
  handle?: Ref<EditorHandle>;
}

export interface EditorHandle {
  /** Changes each chart that change gives something new for, as one step. The ids of those changed. */
  changeCharts: (change: (chart: DocumentChart) => DocumentChart | null) => string[];
}

/**
 * A document's body in Mantine's rich text editor, on the page itself: it
 * looks as it reads. Text is written as rich text and kept as Markdown, and
 * rows and link cards are blocks of the page between it. The toolbar takes the
 * header's place at the top of the window, so nothing on the page moves.
 */
export default function DocumentEditor({ documentId, blocks, onWritten, actions, handle }: Props) {
  const before = useRef(blocks);
  const [content] = useState(() => startingContent(blocks));
  /** The Insert menu, open at a line, and where the slash that opened it is, if one did. */
  const [inserting, setInserting] = useState<(Line & { slash: number | null }) | null>(null);
  /** Choosing what a new link card goes to, and the slash to take out when it's added. */
  const [linking, setLinking] = useState<{ slash: number | null } | null>(null);
  /** Choosing a chart to copy in, beside the one in a row or at the cursor, and the slash to take out. */
  const [copying, setCopying] = useState<{ from: CopyFrom; besideRow: string | null; slash: number | null } | null>(
    null,
  );
  const page = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const store = useAppStore();

  const editor = useEditor({
    extensions,
    content,
    immediatelyRender: true,
    shouldRerenderOnTransaction: false,
    // A new document is ready to type in.
    autofocus: blocks.length === 0 ? 'start' : false,
    editorProps: {
      attributes: {
        class: 'glint-markdown glint-document-text',
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': 'Document text',
      },
    },
    onUpdate: ({ editor: e }) => {
      before.current = fromContent(e.getJSON(), markdownIO(e), before.current);
      onWritten(before.current);
    },
  });

  useImperativeHandle(handle, () => ({ changeCharts: (change) => (editor ? changeEveryChart(editor, change) : []) }), [
    editor,
  ]);

  /**
   * Puts a chart beside the one in a row, or where the cursor is, in a row of
   * its own. A copy's one date filter starts at the document's period, if it
   * has no value of its own.
   */
  const putChart = (added: DocumentChart, besideRow: string | null, slash: number | null) => {
    if (!editor) {
      return;
    }
    const period = store.getState().document.draft?.period ?? null;
    const chart = { ...added, fixedValues: startingAtPeriod(added.filters, added.fixedValues, period) };
    const pos = besideRow === null ? null : rowPos(editor, besideRow);
    if (pos !== null) {
      addBeside(editor, pos, chart);
    } else {
      insertBlock(editor, newRow(chart), slash);
    }
  };

  const charts = useMemo<ChartActions>(
    () => ({
      documentId,
      // The draft has it at once, as the editor writes each change, so the chart editor finds it there.
      newChart: (besideRow, slash: number | null = null) => {
        const chart = pendingChart();
        putChart(chart, besideRow, slash);
        void navigate(`/documents/${documentId}/charts/${chart.id}`);
      },
      editChart: (chartId) => void navigate(`/documents/${documentId}/charts/${chartId}`),
      copyChart: (from, besideRow, slash: number | null = null) => {
        openingDialog();
        setCopying({ from, besideRow, slash });
      },
      hasRoom: () => !!editor && chartCount(editor) < maxCharts,
    }),
    // putChart reads only the editor, which is the same for the editor's life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [documentId, editor, navigate],
  );

  const line = useEditorState({ editor, selector: ({ editor: e }) => (e?.isFocused ? lineAt(e) : null) });
  const inTable = useEditorState({ editor, selector: ({ editor: e }) => e?.isActive('table') ?? false });

  useEffect(() => {
    const where = page.current;
    const open = (event: Event) => {
      const at = lineAt(editor);
      if (at) {
        setInserting({ ...at, slash: (event as CustomEvent<number>).detail });
      }
    };
    where?.addEventListener(slashTyped, open);
    return () => where?.removeEventListener(slashTyped, open);
  }, [editor]);

  /**
   * Set while a dialog opens from the Insert menu, such as to choose what to
   * link to. The menu closing then leaves the keyboard to the dialog, rather
   * than handing it back to the text, which would take what's typed next.
   */
  const toDialog = useRef(false);
  const openingDialog = () => {
    toDialog.current = true;
    requestAnimationFrame(() => requestAnimationFrame(() => (toDialog.current = false)));
  };
  const closeInsert = () => {
    setInserting(null);
    if (!toDialog.current) {
      editor?.commands.focus();
    }
  };

  /** Adds a link to what was chosen, or says why it couldn't. A chart is read first, to show it whole. */
  const addLinkCard = async (item: SearchResult): Promise<string | null> => {
    const target = targetKinds[item.kind];
    if (!editor || !target) {
      return null;
    }
    // Until it's saved, when the server says what each reader may see.
    let shown: LinkTarget = {
      state: 'open',
      name: item.name,
      description: '',
      folderName: item.folderPath.at(-1) ?? '',
      chartType: item.chartType,
      config: '',
      filters: [],
      connectionId: null,
    };
    if (target === 'chart') {
      try {
        const { chart } = await chartClient.getChart({ id: item.id });
        shown = {
          ...shown,
          description: chart!.description,
          config: chart!.config,
          filters: filtersFromMessage(chart!.filters),
          connectionId: chart!.connectionId || null,
        };
      } catch (error) {
        return errorMessage(error);
      }
    }
    const slash = linking?.slash ?? null;
    setLinking(null);
    const id = crypto.randomUUID();
    insertBlock(editor, { kind: 'link', id, target, targetId: item.id, shown, fixedValues: [] }, slash);
    return null;
  };

  const plus = inserting ?? (line && line.left >= plusRoom ? line : null);

  return (
    <ChartActionsContext value={charts}>
    <RichTextEditor
      editor={editor}
      labels={labels}
      withTypographyStyles={false}
      variant="subtle"
      className="glint-document-editor"
      w="100%"
      // The editor has no look of its own: it's the page.
      styles={{
        root: { border: 0 },
        toolbar: {
          flex: '1 1 auto',
          minWidth: 0,
          padding: 0,
          border: 0,
          backgroundColor: 'transparent',
          flexWrap: 'nowrap',
          overflowX: 'auto',
        },
      }}
    >
      <Portal>
        <Box className="glint-editor-bar">
          <Group maw={rowWidth + 2 * plusRoom} mx="auto" h="100%" px="md" gap="sm" wrap="nowrap">
            <RichTextEditor.Toolbar>
              <RichTextEditor.ControlsGroup>
                <RichTextEditor.H1 />
                <RichTextEditor.H2 />
                <RichTextEditor.H3 />
              </RichTextEditor.ControlsGroup>
              <RichTextEditor.ControlsGroup>
                <RichTextEditor.Bold />
                <RichTextEditor.Italic />
                <RichTextEditor.Strikethrough />
                <RichTextEditor.Code />
                <LinkControl documentId={documentId} />
              </RichTextEditor.ControlsGroup>
              <RichTextEditor.ControlsGroup>
                <RichTextEditor.BulletList />
                <RichTextEditor.OrderedList />
                <RichTextEditor.TaskList />
              </RichTextEditor.ControlsGroup>
              <RichTextEditor.ControlsGroup>
                <RichTextEditor.Blockquote />
                <RichTextEditor.CodeBlock />
                <RichTextEditor.TableInsert />
                <RichTextEditor.Hr />
              </RichTextEditor.ControlsGroup>
              {inTable && (
                <RichTextEditor.ControlsGroup>
                  <RichTextEditor.TableRowAfter />
                  <RichTextEditor.TableColumnAfter />
                  <RichTextEditor.TableRowDelete />
                  <RichTextEditor.TableColumnDelete />
                  <RichTextEditor.TableDelete />
                </RichTextEditor.ControlsGroup>
              )}
              <RichTextEditor.ControlsGroup>
                <RichTextEditor.Undo />
                <RichTextEditor.Redo />
              </RichTextEditor.ControlsGroup>
              <Menu position="bottom-start">
                <Menu.Target>
                  <Button size="xs" variant="default" rightSection={<span aria-hidden>▾</span>}>
                    Insert
                  </Button>
                </Menu.Target>
                <Menu.Dropdown>
                  <InsertItems
                    charts={charts}
                    slash={null}
                    onLinkCard={() => {
                      openingDialog();
                      setLinking({ slash: null });
                    }}
                  />
                </Menu.Dropdown>
              </Menu>
            </RichTextEditor.Toolbar>
            <Group gap="xs" wrap="nowrap" ml="auto">
              {actions}
            </Group>
          </Group>
        </Box>
      </Portal>
      <Box pos="relative" ref={page}>
        {/*
          Tiptap's own, not RichTextEditor.Content: Mantine's styles for content reach every
          table and div inside it, charts' included. editor.css styles the text alone.
        */}
        <EditorContent editor={editor} />
        {/* Clicking below the last block writes on a line at the end, as in any editor. */}
        <Box
          className="glint-editor-tail"
          data-testid="below-the-text"
          onMouseDown={(event) => {
            event.preventDefault();
            if (editor) {
              writeAtEnd(editor);
            }
          }}
        />
        {plus && (
          <Menu opened={inserting !== null} onChange={(opened) => !opened && closeInsert()} position="bottom-start">
            <Menu.Target>
              <ActionIcon
                variant="subtle"
                color="gray"
                size="md"
                aria-label="Insert"
                pos="absolute"
                top={plus.top + (plus.height - 28) / 2}
                left={plus.left - plusRoom}
                // Choosing it mustn't take the cursor off the line.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => (inserting ? closeInsert() : setInserting({ ...plus, slash: null }))}
              >
                +
              </ActionIcon>
            </Menu.Target>
            <Menu.Dropdown>
              <InsertItems
                charts={charts}
                slash={inserting?.slash ?? null}
                onChosen={() => setInserting(null)}
                onLinkCard={() => {
                  openingDialog();
                  setLinking({ slash: inserting?.slash ?? null });
                  setInserting(null);
                }}
              />
            </Menu.Dropdown>
          </Menu>
        )}
      </Box>
      {copying && (
        <CopyChartDialog
          from={copying.from}
          onCopy={(chart) => {
            setCopying(null);
            putChart(chart, copying.besideRow, copying.slash);
          }}
          onClose={() => {
            setCopying(null);
            editor?.commands.focus();
          }}
        />
      )}
      {linking && (
        <LinkCardDialog
          documentId={documentId}
          onChoose={addLinkCard}
          onClose={() => {
            setLinking(null);
            editor?.commands.focus();
          }}
        />
      )}
    </RichTextEditor>
    </ChartActionsContext>
  );
}

/**
 * What the Insert menu puts in a document: a chart of its own, new or copied,
 * or a link to something kept elsewhere. Each says which it makes. Images come
 * with their own step.
 */
function InsertItems({
  charts: actions,
  slash,
  onChosen,
  onLinkCard,
}: {
  charts: ChartActions;
  /** The slash typed to open the menu, to take out with what's put in. */
  slash: number | null;
  /** Called first, when an item is chosen. */
  onChosen?: () => void;
  onLinkCard: () => void;
}) {
  const room = actions.hasRoom();
  const pick = (act: () => void) => () => {
    onChosen?.();
    act();
  };
  return (
    <>
      <Menu.Label>Chart, the document’s own copy</Menu.Label>
      {room ? (
        <>
          <Menu.Item onClick={pick(() => actions.newChart(null, slash))}>New chart</Menu.Item>
          <Menu.Item onClick={pick(() => actions.copyChart('chart', null, slash))}>Copy a saved chart…</Menu.Item>
          <Menu.Item onClick={pick(() => actions.copyChart('dashboard', null, slash))}>
            Copy a chart from a dashboard…
          </Menu.Item>
        </>
      ) : (
        <Menu.Item disabled>A document holds at most {maxCharts} charts</Menu.Item>
      )}
      <Menu.Divider />
      <Menu.Label>Link, shown as it is elsewhere</Menu.Label>
      <Menu.Item onClick={onLinkCard}>Link to a chart, dashboard, or document…</Menu.Item>
    </>
  );
}

/** Chooses what a link card points to. */
function LinkCardDialog({
  documentId,
  onChoose,
  onClose,
}: {
  documentId: string;
  /** Adds the link, or says why it couldn't. */
  onChoose: (item: SearchResult) => Promise<string | null>;
  onClose: () => void;
}) {
  const [text, setText] = useState('');
  const [adding, setAdding] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const choose = async (item: SearchResult) => {
    setAdding(true);
    setProblem(null);
    const failed = await onChoose(item);
    setAdding(false);
    setProblem(failed);
  };
  return (
    <Modal opened onClose={onClose} title="Link to a chart, dashboard, or document">
      <Stack>
        <Text size="sm" c="dimmed">
          A chart shows whole, as it’s saved now, with values you choose for its filters. A dashboard or document
          shows as a card. Each reader sees it only if they can open it.
        </Text>
        {problem && (
          <Alert color="red" title="It couldn’t be linked">
            {problem}
          </Alert>
        )}
        <TextInput
          data-autofocus
          aria-label="Find"
          placeholder="Find a chart, dashboard, or document"
          value={text}
          onChange={(event) => setText(event.currentTarget.value)}
        />
        {adding ? (
          <Loader size="sm" aria-label="Adding the link" />
        ) : (
          <GlintItems text={text} exclude={documentId} onChoose={choose} />
        )}
      </Stack>
    </Modal>
  );
}
