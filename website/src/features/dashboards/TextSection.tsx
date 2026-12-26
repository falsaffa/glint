import { ActionIcon, Box, Group, Loader, Menu, Paper, Text, Textarea, Tooltip } from '@mantine/core';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';

import { CogIcon, DuplicateIcon, PencilIcon, TrashIcon } from '../../components/icons';
import { TextPadding } from '../../gen/glint/v1/dashboard_content_pb';
import { maxTextLength, type DashboardText } from './dashboardSlice';
import type { Handles } from './DashboardGrid';

// Only dashboards with text need it.
const Markdown = lazy(() => import('../../components/Markdown'));

interface Props {
  text: DashboardText;
  /** In edit mode: the handles that move and resize it, and what its buttons do. */
  editing?: {
    handles: Handles | null;
    /** Whether its Markdown is being written now. */
    writing: boolean;
    onWriting: (writing: boolean) => void;
    onChange: (markdown: string) => void;
    onPadding: (padding: TextPadding) => void;
    onDuplicate: () => void;
    /** Why it can't be duplicated, if it can't. */
    duplicateBlocked: string | null;
    onRemove: () => void;
  };
}

const paddings = [
  { padding: TextPadding.UNSPECIFIED, label: 'None', room: undefined },
  { padding: TextPadding.MEDIUM, label: 'Medium', room: 'md' },
  { padding: TextPadding.EXTRA_LARGE, label: 'Extra large', room: 'xl' },
];

/** What to call some text: the start of its first line, without the marks before it. */
export function textName(markdown: string): string {
  const first = markdown
    .split('\n')
    .map((line) => line.replace(/^[\s#>*+\-|`~_]+/, '').trim())
    .find(Boolean);
  if (!first) {
    return 'Empty text';
  }
  const start = [...first].slice(0, 40).join('');
  return start === first ? first : `${start.trimEnd()}…`;
}

/**
 * Text on a dashboard, straight on the page: no border, background, or title.
 * What doesn't fit its place scrolls. In edit mode it's written in place, and
 * its buttons float over it, so it keeps its size.
 */
export function TextSection({ text, editing }: Props) {
  const { markdown } = text;
  const name = textName(markdown);
  const handles = editing?.handles;
  const pencil = useRef<HTMLButtonElement>(null);
  return (
    <Box
      role="group"
      aria-label={name}
      // It has no surface to raise, so it only comes off the page while it's dragged.
      className={handles?.dragging ? 'glint-text glint-lift glint-card' : 'glint-text'}
      data-lift={handles?.dragging ? 'floating' : undefined}
      data-editing={editing ? true : undefined}
    >
      {editing?.writing ? (
        <Writing
          name={name}
          markdown={markdown}
          onChange={editing.onChange}
          onDone={(byKey) => {
            editing.onWriting(false);
            if (byKey) {
              pencil.current?.focus();
            }
          }}
        />
      ) : (
        <Shown
          name={name}
          markdown={markdown}
          room={paddings.find((p) => p.padding === text.padding)?.room}
          onWrite={editing && (() => editing.onWriting(true))}
        />
      )}
      {editing && (
        <Paper withBorder className="glint-text-tools glint-card" top={-6} right={6} p={2}>
          <Group gap={2} wrap="nowrap">
            {handles && (
              <ActionIcon
                variant="subtle"
                color="gray"
                size="sm"
                aria-label={`Move ${name}`}
                title="Drag to move, or use the arrow keys"
                {...handles.move}
              >
                ⠿
              </ActionIcon>
            )}
            <Tooltip label="Edit text" withinPortal>
              <ActionIcon
                ref={pencil}
                variant="subtle"
                color="gray"
                size="sm"
                aria-label={`Edit ${name}`}
                onClick={() => editing.onWriting(true)}
              >
                <PencilIcon size={14} />
              </ActionIcon>
            </Tooltip>
            <Menu position="bottom-end">
              <Menu.Target>
                <ActionIcon variant="subtle" color="gray" size="sm" aria-label={`Settings of ${name}`} title="Settings">
                  <CogIcon size={14} />
                </ActionIcon>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Label>Padding</Menu.Label>
                <Menu.RadioGroup
                  value={String(text.padding)}
                  onChange={(value) => editing.onPadding(Number(value) as TextPadding)}
                >
                  {paddings.map(({ padding, label }) => (
                    <Menu.RadioItem key={padding} value={String(padding)}>
                      {label}
                    </Menu.RadioItem>
                  ))}
                </Menu.RadioGroup>
              </Menu.Dropdown>
            </Menu>
            <Tooltip label={editing.duplicateBlocked ?? 'Duplicate'} withinPortal>
              <ActionIcon
                variant="subtle"
                color="gray"
                size="sm"
                aria-label={`Duplicate ${name}`}
                aria-disabled={editing.duplicateBlocked !== null || undefined}
                data-disabled={editing.duplicateBlocked !== null || undefined}
                onClick={() => editing.duplicateBlocked === null && editing.onDuplicate()}
              >
                <DuplicateIcon size={14} />
              </ActionIcon>
            </Tooltip>
            <Tooltip label="Remove" withinPortal>
              <ActionIcon
                variant="subtle"
                color="red"
                size="sm"
                aria-label={`Remove ${name}`}
                onClick={editing.onRemove}
              >
                <TrashIcon size={14} />
              </ActionIcon>
            </Tooltip>
          </Group>
        </Paper>
      )}
      {handles && (
        <Box className="glint-text-tools glint-card" right={2} bottom={2}>
          <ActionIcon
            variant="subtle"
            color="gray"
            size="sm"
            aria-label={`Resize ${name}`}
            title="Drag to resize, or use the arrow keys"
            {...handles.resize}
          >
            ◢
          </ActionIcon>
        </Box>
      )}
    </Box>
  );
}

interface ShownProps {
  name: string;
  markdown: string;
  /** The room around the text, which scrolls with it. */
  room: string | undefined;
  onWrite?: () => void;
}

function Shown({ name, markdown, room, onWrite }: ShownProps) {
  const body = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState({ scrolls: false, more: false });

  useEffect(() => {
    const box = body.current;
    if (!box) {
      return;
    }
    const measure = () => {
      const scrolls = box.scrollHeight > box.clientHeight + 1;
      const more = scrolls && box.scrollTop + box.clientHeight < box.scrollHeight - 1;
      setScroll((s) => (s.scrolls === scrolls && s.more === more ? s : { scrolls, more }));
    };
    measure();
    box.addEventListener('scroll', measure, { passive: true });
    // Its place can change, and so can the text's height, such as once it has loaded.
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    watch.observe(box.firstElementChild!);
    return () => {
      box.removeEventListener('scroll', measure);
      watch.disconnect();
    };
  }, []);

  return (
    <>
      <div
        ref={body}
        className="glint-text-body"
        // Reached with Tab only if there's something to scroll.
        {...(scroll.scrolls && { tabIndex: 0, role: 'region', 'aria-label': `${name}, scrolls` })}
        onDoubleClick={onWrite}
      >
        <Box p={room}>
          {markdown.trim() ? (
            <Suspense fallback={<Loader size="xs" aria-label="Loading text" />}>
              <Markdown text={markdown} />
            </Suspense>
          ) : (
            <Text c="dimmed">Empty text</Text>
          )}
        </Box>
      </div>
      {scroll.more && <div className="glint-text-more" data-testid="more-text" />}
    </>
  );
}

interface WritingProps {
  name: string;
  markdown: string;
  onChange: (markdown: string) => void;
  /** Done writing, with Escape or by going elsewhere. */
  onDone: (byKey: boolean) => void;
}

/** The text's Markdown, in a box the size of the text. */
function Writing({ name, markdown, onChange, onDone }: WritingProps) {
  const left = maxTextLength - markdown.length;
  return (
    <>
      <Textarea
        aria-label={`Markdown of ${name}`}
        placeholder="Write in Markdown: # Heading, **bold**, - list"
        autoFocus
        // Without this, writing would start before what's there.
        onFocus={({ currentTarget: { value }, currentTarget }) => currentTarget.setSelectionRange(value.length, value.length)}
        value={markdown}
        onChange={(event) => onChange(event.currentTarget.value)}
        maxLength={maxTextLength}
        rows={8}
        h="100%"
        styles={{ wrapper: { height: '100%' }, input: { height: '100%', resize: 'none' } }}
        onKeyDown={(event) => {
          // Escape also closes what an input method suggests.
          if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
            event.stopPropagation();
            onDone(true);
          }
        }}
        onBlur={(event) => {
          // Going to another window isn't going elsewhere on the page.
          if (document.activeElement !== event.currentTarget) {
            onDone(false);
          }
        }}
      />
      {left < 500 && (
        <Text size="xs" c="dimmed" bg="var(--mantine-color-body)" px={6} pos="absolute" left={8} bottom={-8} role="status">
          {left === 1 ? '1 character left' : `${left} characters left`}
        </Text>
      )}
    </>
  );
}
