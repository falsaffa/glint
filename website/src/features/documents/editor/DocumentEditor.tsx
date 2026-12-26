import '@mantine/tiptap/styles.css';
import './editor.css';

import { ActionIcon, Box, Button, Group, Loader, Menu, Modal, Portal, Stack, Text, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { RichTextEditor, type RichTextEditorLabels } from '@mantine/tiptap';
import { Editor, Extension } from '@tiptap/core';
import { Placeholder } from '@tiptap/extensions';
import { Plugin, TextSelection } from '@tiptap/pm/state';
import { EditorContent, ReactNodeViewRenderer, useEditor, useEditorState } from '@tiptap/react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';

import type { SearchResult } from '../../../gen/glint/v1/search_pb';
import { chartClient } from '../../../api/clients';
import { errorMessage } from '../../../api/errors';
import { useAppDispatch, useAppSelector, useAppStore } from '../../../store';
import { CopyChartDialog, type CopyFrom } from '../CopyChartDialog';
import {
  filtersFromMessage,
  maxCharts,
  newRow,
  pendingChart,
  rowOf,
  uploadingImage,
  type Block,
  type DocumentChart,
  type LinkTarget,
} from '../documentSlice';
import { refusalOfFile, startUpload } from '../uploads';
import { rowWidth } from '../FigureRow';
import { fromContent, markdownIO, toContent } from './blocks';
import { ImageItem, LinkView, RowView } from './BlockViews';
import { ChartActionsContext, type ChartActions } from './chartActions';
import { textExtensions } from './extensions';
import { GlintItems, linkable, linkableButCharts, targetKinds } from './GlintItems';
import { LinkControl } from './LinkControl';
import { LinkNode, RowNode } from './nodes';
import { closeSlash, SlashMenu, slashKey, slashPlugin, slashQuery, type SlashChoice } from './SlashMenu';
import { TableMenu } from './TableMenu';
import {
  addBeside,
  addFigureBeside,
  chartCount,
  emptyLineAt,
  insertBlock,
  insertRows,
  moveBlock,
  rowPos,
  selectedBlock,
  writeAtEnd,
} from './operations';
import { Callout } from '../../../components/Callout';

/** Said where images would be added, without an image bucket. */
export const noImageBucket = 'Images need an image bucket, which an Admin sets up';

/** The files a drop or a paste brings, if it brings any. */
const filesOf = (data: DataTransfer | null) => [...(data?.files ?? [])];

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

/** Text that reads as Markdown, such as a list or a heading copied from a chat. */
const markdownPattern = /^(#{1,6}\s|\s*[-*+]\s|\s*\d+[.)]\s|>\s|\|.*\||```)|\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\)/m;

/**
 * A slash typed on an empty line opens the slash menu there, which takes the
 * keys it needs first, and Alt with an arrow moves the selected block. Markdown pasted as plain text is read as
 * Markdown, so it keeps its headings, lists, and links; other text and HTML
 * paste as ProseMirror has them, keeping only what the document can hold.
 */
const BlockKeys = Extension.create({
  name: 'glintBlockKeys',
  // Before the editor's own keys, so that Enter in the slash menu chooses rather than starting a line.
  priority: 1000,
  addKeyboardShortcuts() {
    return {
      'Alt-ArrowUp': () => moveSelected(this.editor, -1),
      'Alt-ArrowDown': () => moveSelected(this.editor, 1),
    };
  },
  addProseMirrorPlugins() {
    return [
      slashPlugin(() => this.editor),
      new Plugin({
        props: {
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

function lineAt(editor: Editor | null, at: number | null = editor && emptyLineAt(editor)): Line | null {
  const pos = at;
  const dom = pos === null || !editor ? null : editor.view.nodeDOM(pos);
  if (!(dom instanceof HTMLElement)) {
    return null;
  }
  return { pos: pos!, top: dom.offsetTop, left: dom.offsetLeft, height: dom.offsetHeight };
}

/** Room for the plus sign at a line's left, without covering the text. */
const plusRoom = 36;

interface Props {
  /** Empty for a context entry's copy of one, which is no document of its own. */
  documentId: string;
  /** The body to start from. */
  blocks: Block[];
  /** Each change to the body. */
  onWritten: (blocks: Block[]) => void;
  /** At the end of the toolbar, such as Cancel and Save. */
  actions: ReactNode;
  /**
   * For a context entry's copy of a document: opens one of its charts in the
   * entry's own chart editor. A chart there is always the copy's own, so none
   * can be linked to.
   */
  onOpenChart?: (chartId: string) => void;
}

/**
 * A document's body in Mantine's rich text editor, on the page itself: it
 * looks as it reads. Text is written as rich text and kept as Markdown, and
 * rows and link cards are blocks of the page between it. The toolbar takes the
 * header's place at the top of the window, so nothing on the page moves.
 */
export default function DocumentEditor({ documentId, blocks, onWritten, actions, onOpenChart }: Props) {
  const linksCharts = !onOpenChart;
  const before = useRef(blocks);
  const [content] = useState(() => startingContent(blocks));
  /** The Insert menu, open at a line. */
  const [inserting, setInserting] = useState<Line | null>(null);
  /** Choosing what a new link card goes to, and the slash to take out when it's added. */
  const [linking, setLinking] = useState<{ slash: number | null } | null>(null);
  /** Choosing a chart to copy in, beside the one in a row or at the cursor, and the slash to take out. */
  const [copying, setCopying] = useState<{ from: CopyFrom; besideRow: string | null; slash: number | null } | null>(
    null,
  );
  const page = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const store = useAppStore();
  const picker = useRef<HTMLInputElement>(null);
  /** Where picked images go: beside the one in a row, or where the cursor is, and the slash to take out. */
  const picking = useRef<{ besideRow: string | null; slash: number | null }>({ besideRow: null, slash: null });
  /** Adds image files, read when they're dropped or pasted, since the editor's handlers are made once. */
  const addImagesRef = useRef<(files: File[], besideRow: string | null, slash: number | null, atEnd?: boolean) => void>(
    () => {},
  );
  /** Whether image files are being dragged over the space below the text, which puts them at the end. */
  const [droppingAtEnd, setDroppingAtEnd] = useState(false);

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
      // Image files dropped or pasted are uploaded, each in a row of its own, where they're let go or at the cursor.
      handleDrop: (view, event, _slice, moved) => {
        const files = filesOf(event.dataTransfer);
        if (moved || files.length === 0) {
          return false;
        }
        event.preventDefault();
        // Let go below the last block, they go at the end, as below the text.
        const last = view.dom.lastElementChild?.getBoundingClientRect();
        const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
        if (!at || (last && event.clientY > last.bottom)) {
          addImagesRef.current(files, null, null, true);
          return true;
        }
        view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(at.pos))));
        addImagesRef.current(files, null, null);
        return true;
      },
      handlePaste: (_view, event) => {
        const files = filesOf(event.clipboardData);
        if (files.length === 0) {
          return false;
        }
        event.preventDefault();
        addImagesRef.current(files, null, null);
        return true;
      },
    },
    onUpdate: ({ editor: e }) => {
      before.current = fromContent(e.getJSON(), markdownIO(e), before.current);
      onWritten(before.current);
    },
  });

  /** Puts a chart beside the one in a row, or where the cursor is, in a row of its own. */
  const putChart = (chart: DocumentChart, besideRow: string | null, slash: number | null) => {
    if (!editor) {
      return;
    }
    const pos = besideRow === null ? null : rowPos(editor, besideRow);
    if (pos !== null) {
      addBeside(editor, pos, chart);
    } else {
      insertBlock(editor, newRow(chart), slash);
    }
  };

  /**
   * Uploads image files into the document: the first beside the one in a
   * row, if one's given, or each in a row of its own where the cursor is, one
   * after another. A file that isn't an image Glint keeps is left out, saying why.
   */
  const addImages = async (files: File[], besideRow: string | null, slash: number | null, atEnd = false) => {
    const how = store.getState().document.imageUploads;
    if (!editor) {
      return;
    }
    if (!how.available) {
      notifications.show({ color: 'red', message: `${noImageBucket}.` });
      return;
    }
    const accepted: File[] = [];
    for (const file of files) {
      const refusal = await refusalOfFile(file);
      if (refusal) {
        notifications.show({ color: 'red', title: `${file.name} wasn’t added`, message: refusal });
      } else {
        accepted.push(file);
      }
    }
    const figures = accepted.map((file) => uploadingImage(startUpload(dispatch, documentId, file, how), file.name));
    const pos = besideRow === null ? null : rowPos(editor, besideRow);
    if (pos !== null && figures.length > 0) {
      addFigureBeside(editor, pos, figures.shift()!);
    }
    if (figures.length > 0) {
      if (atEnd) {
        writeAtEnd(editor);
      }
      insertRows(editor, figures.map(rowOf), slash);
    }
  };
  useEffect(() => {
    addImagesRef.current = (files, besideRow, slash, atEnd) => void addImages(files, besideRow, slash, atEnd);
  });

  // Files let go anywhere else on the page don't open in its place, which would lose what's written.
  useEffect(() => {
    const keep = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes('Files')) {
        event.preventDefault();
      }
    };
    window.addEventListener('dragover', keep);
    window.addEventListener('drop', keep);
    return () => {
      window.removeEventListener('dragover', keep);
      window.removeEventListener('drop', keep);
    };
  }, []);

  const imagesOff = useAppSelector((s) => (s.document.imageUploads.available ? null : noImageBucket));

  // Read when a chart is opened, so that a new one from the page doesn't make the actions anew.
  const openChart = useRef<(chartId: string) => void>(() => {});
  useEffect(() => {
    openChart.current = onOpenChart ?? ((chartId) => void navigate(`/documents/${documentId}/charts/${chartId}`));
  });

  const charts = useMemo<ChartActions>(
    () => ({
      documentId,
      // The draft has it at once, as the editor writes each change, so the chart editor finds it there.
      newChart: (besideRow, slash: number | null = null) => {
        const chart = pendingChart();
        putChart(chart, besideRow, slash);
        openChart.current(chart.id);
      },
      editChart: (chartId) => openChart.current(chartId),
      copyChart: (from, besideRow, slash: number | null = null) => {
        openingDialog();
        setCopying({ from, besideRow, slash });
      },
      hasRoom: () => !!editor && chartCount(editor) < maxCharts,
      imagesOff,
      pickImages: (besideRow, slash: number | null = null) => {
        picking.current = { besideRow, slash };
        const input = picker.current;
        if (input) {
          // One beside another, since a row holds two.
          input.multiple = besideRow === null;
          input.value = '';
          input.click();
        }
      },
    }),
    // putChart reads only the editor, which is the same for the editor's life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [documentId, editor, imagesOff],
  );

  const line = useEditorState({ editor, selector: ({ editor: e }) => (e?.isFocused ? lineAt(e) : null) });
  const room = useEditorState({ editor, selector: ({ editor: e }) => !!e && chartCount(e) < maxCharts });

  /** The slash menu, open under the line its slash was typed on, with what's been typed after it. */
  const slashing = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      const slash = e && slashKey.getState(e.state);
      const query = e && slash != null ? slashQuery(e.state, slash) : null;
      const at = query !== null ? lineAt(e, e!.state.doc.resolve(slash!).before()) : null;
      return at && { ...at, slash: slash!, query: query! };
    },
  });

  useEffect(() => {
    const close = () => editor && closeSlash(editor);
    editor?.on('blur', close);
    return () => {
      editor?.off('blur', close);
    };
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
    insertBlock(editor, { kind: 'link', id, target, targetId: item.id, shown, fixedValues: [], caption: '' }, slash);
    return null;
  };

  const plus = inserting ?? (line && line.left >= plusRoom && !slashing ? line : null);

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
                    linksCharts={linksCharts}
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
        {/* Image files let go there go at the end too. */}
        <Box
          className="glint-editor-tail"
          data-testid="below-the-text"
          data-dropping={droppingAtEnd || undefined}
          onMouseDown={(event) => {
            event.preventDefault();
            if (editor) {
              writeAtEnd(editor);
            }
          }}
          onDragOver={(event) => {
            if (event.dataTransfer.types.includes('Files')) {
              event.preventDefault();
              event.dataTransfer.dropEffect = 'copy';
              setDroppingAtEnd(true);
            }
          }}
          onDragLeave={() => setDroppingAtEnd(false)}
          onDrop={(event) => {
            setDroppingAtEnd(false);
            const files = filesOf(event.dataTransfer);
            if (files.length > 0) {
              event.preventDefault();
              addImagesRef.current(files, null, null, true);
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
                onClick={() => (inserting ? closeInsert() : setInserting(plus))}
              >
                +
              </ActionIcon>
            </Menu.Target>
            <Menu.Dropdown>
              <InsertItems
                charts={charts}
                linksCharts={linksCharts}
                editor={editor}
                onChosen={() => setInserting(null)}
                onLinkCard={() => {
                  openingDialog();
                  setLinking({ slash: null });
                  setInserting(null);
                }}
              />
            </Menu.Dropdown>
          </Menu>
        )}
        {editor && <TableMenu editor={editor} />}
        {editor && slashing && (
          <SlashMenu
            editor={editor}
            slash={slashing.slash}
            query={slashing.query}
            choices={slashChoices(room, imagesOff, linksCharts)}
            onChoose={(id) => {
              const text = textInserts.find((t) => t.id === id);
              if (text) {
                text.put(editor);
              } else if (id === 'new-chart') {
                charts.newChart(null);
              } else if (id === 'copy-chart' || id === 'copy-dashboard-chart') {
                charts.copyChart(id === 'copy-chart' ? 'chart' : 'dashboard', null);
              } else if (id === 'link') {
                openingDialog();
                setLinking({ slash: null });
              } else if (id === 'image') {
                charts.pickImages(null);
              }
            }}
            top={slashing.top + slashing.height + 4}
            left={slashing.left}
            onClose={() => closeSlash(editor)}
          />
        )}
      </Box>
      <input
        ref={picker}
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp"
        hidden
        aria-label="Image files to add"
        data-testid="image-picker"
        onChange={(event) => {
          const files = [...(event.currentTarget.files ?? [])];
          const { besideRow, slash } = picking.current;
          if (files.length > 0) {
            void addImages(files, besideRow, slash);
          } else {
            editor?.commands.focus();
          }
        }}
      />
      {copying && (
        <CopyChartDialog
          from={copying.from}
          canLink={linksCharts}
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
          charts={linksCharts}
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

/** Text of a kind the slash menu and the Insert menu at a line put in, as the toolbar does. */
const textInserts: { id: string; label: string; words: string; put: (editor: Editor) => void }[] = [
  {
    id: 'table',
    label: 'Table',
    words: 'grid rows columns',
    put: (e) => e.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
  },
  { id: 'quote', label: 'Quote', words: 'blockquote', put: (e) => e.chain().focus().toggleBlockquote().run() },
  {
    id: 'code-block',
    label: 'Code block',
    words: 'sql snippet',
    put: (e) => e.chain().focus().toggleCodeBlock().run(),
  },
];

/** What a link can go to, in words. */
const linkableWords = (charts: boolean) => (charts ? 'a chart, dashboard, or document' : 'a dashboard or document');

/** What the slash menu offers, with room or not for another chart, images on or off, and links to charts or not. */
function slashChoices(room: boolean, imagesOff: string | null, linksCharts: boolean): SlashChoice[] {
  const chart = 'Chart, the document’s own copy';
  return [
    ...textInserts.map(({ id, label, words }) => ({ id, label, words, group: 'Text' })),
    ...(room
      ? [
          { id: 'new-chart', label: 'New chart', group: chart },
          { id: 'copy-chart', label: 'Copy a saved chart…', group: chart },
          { id: 'copy-dashboard-chart', label: 'Copy a chart from a dashboard…', group: chart },
        ]
      : [
          {
            id: 'no-room',
            label: 'New chart',
            words: 'copy saved dashboard',
            group: chart,
            disabledReason: `A document holds at most ${maxCharts} charts`,
          },
        ]),
    {
      id: 'image',
      label: 'Image…',
      words: 'picture photo screenshot upload',
      group: 'Image, kept as it’s uploaded',
      disabledReason: imagesOff ?? undefined,
    },
    { id: 'link', label: `Link to ${linkableWords(linksCharts)}…`, words: 'card', group: 'Link, shown as it is elsewhere' },
  ];
}

/**
 * What the Insert menu puts in a document: a chart of its own, new or copied,
 * or a link to something kept elsewhere, and at a line also a table, a quote,
 * or a code block. Each says which it makes. Images come with their own step.
 */
function InsertItems({
  charts: actions,
  linksCharts,
  editor,
  onChosen,
  onLinkCard,
}: {
  charts: ChartActions;
  linksCharts: boolean;
  /** At a line, the editor to put text in. */
  editor?: Editor | null;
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
      {editor && (
        <>
          <Menu.Label>Text</Menu.Label>
          {textInserts.map((t) => (
            <Menu.Item key={t.id} onClick={pick(() => t.put(editor))}>
              {t.label}
            </Menu.Item>
          ))}
          <Menu.Divider />
        </>
      )}
      <Menu.Label>Chart, the document’s own copy</Menu.Label>
      {room ? (
        <>
          <Menu.Item onClick={pick(() => actions.newChart(null))}>New chart</Menu.Item>
          <Menu.Item onClick={pick(() => actions.copyChart('chart', null))}>Copy a saved chart…</Menu.Item>
          <Menu.Item onClick={pick(() => actions.copyChart('dashboard', null))}>
            Copy a chart from a dashboard…
          </Menu.Item>
        </>
      ) : (
        <Menu.Item disabled>A document holds at most {maxCharts} charts</Menu.Item>
      )}
      <Menu.Divider />
      <Menu.Label>Image, kept as it’s uploaded</Menu.Label>
      <ImageItem onPick={pick(() => actions.pickImages(null))} />
      <Menu.Divider />
      <Menu.Label>Link, shown as it is elsewhere</Menu.Label>
      <Menu.Item onClick={onLinkCard}>Link to {linkableWords(linksCharts)}…</Menu.Item>
    </>
  );
}

/** Chooses what a link card points to. */
function LinkCardDialog({
  documentId,
  charts,
  onChoose,
  onClose,
}: {
  documentId: string;
  /** Whether charts can be linked to. */
  charts: boolean;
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
    <Modal opened onClose={onClose} title={`Link to ${linkableWords(charts)}`}>
      <Stack>
        <Text size="sm" c="dimmed">
          {charts && 'A chart shows whole, as it’s saved now, with values you choose for its filters. '}A dashboard or
          document shows as a card. Each reader sees it only if they can open it.
          {!charts && ' To show a chart here, copy it in.'}
        </Text>
        {problem && (
          <Callout kind="error" title="It couldn’t be linked">
            {problem}
          </Callout>
        )}
        <TextInput
          data-autofocus
          aria-label="Find"
          placeholder={`Find ${linkableWords(charts)}`}
          value={text}
          onChange={(event) => setText(event.currentTarget.value)}
        />
        {adding ? (
          <Loader size="sm" aria-label="Adding the link" />
        ) : (
          <GlintItems
            text={text}
            exclude={documentId}
            offer={charts ? linkable : linkableButCharts}
            onChoose={choose}
          />
        )}
      </Stack>
    </Modal>
  );
}
