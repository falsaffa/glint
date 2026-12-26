import { Paper, Text } from '@mantine/core';
import { lazy, Suspense, type CSSProperties, type ReactNode } from 'react';

import { asOneParagraph } from './editor/caption';

const Markdown = lazy(() => import('../../components/Markdown'));

/**
 * A figure's box, such as a chart's, when its caption is below it: open at
 * the bottom, where the caption's frame takes over its border.
 */
export const openBelow: CSSProperties = { borderBottomWidth: 0, borderBottomLeftRadius: 0, borderBottomRightRadius: 0 };

/**
 * A figure's caption, inside the figure's own border, which runs on down
 * around it, so it's plain which figure the words are about. It's the
 * figure's figcaption. While editing, children is the editor for it.
 */
export function FigureCaption({
  text,
  children,
  paddedAbove = false,
}: {
  text: string;
  children?: ReactNode;
  /** Whether the box above has padding of its own at the bottom, as a chart's does, so the caption needs none above it. */
  paddedAbove?: boolean;
}) {
  return (
    <Paper
      component="figcaption"
      withBorder
      m={0}
      px="sm"
      pt={paddedAbove ? 0 : 'xs'}
      pb="sm"
      className="glint-figure-caption"
      style={{ borderTopWidth: 0, borderTopLeftRadius: 0, borderTopRightRadius: 0 }}
    >
      {children ?? (
        <Text size="sm" c="dimmed" component="div">
          <Suspense fallback={text}>
            <Markdown text={asOneParagraph(text)} inline />
          </Suspense>
        </Text>
      )}
    </Paper>
  );
}
