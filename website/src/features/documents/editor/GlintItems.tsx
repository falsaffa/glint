import { Button, Loader, NavLink, ScrollArea, Stack, Text } from '@mantine/core';
import { createElement } from 'react';

import { SearchKind, type SearchResult } from '../../../gen/glint/v1/search_pb';
import { kinds, type Kind } from '../../search/kinds';
import { useSearch } from '../../search/useSearch';
import type { LinkTargetKind } from '../documentSlice';
import { Callout } from '../../../components/Callout';

/** What can be linked to: everything people open, but folders. */
export const linkable: Kind[] = [SearchKind.CHART, SearchKind.DASHBOARD, SearchKind.DOCUMENT];

/** What can be linked to where a chart has to be a copy, as in a context entry. */
export const linkableButCharts: Kind[] = [SearchKind.DASHBOARD, SearchKind.DOCUMENT];

export const targetKinds: Partial<Record<SearchKind, LinkTargetKind>> = {
  [SearchKind.CHART]: 'chart',
  [SearchKind.DASHBOARD]: 'dashboard',
  [SearchKind.DOCUMENT]: 'document',
};

/** Where a found item opens, as a Glint address. */
export const pathOf = (item: SearchResult) => `${kinds[item.kind as Kind].path}/${item.id}`;

/**
 * Glint's charts, dashboards, and documents that match the text, to choose one
 * from, so that nobody has to copy an address. With no text, what changed last.
 */
export function GlintItems({
  text,
  exclude,
  offer = linkable,
  onChoose,
}: {
  text: string;
  /** Not offered, such as the document being written. */
  exclude?: string;
  /** The kinds to offer. */
  offer?: Kind[];
  onChoose: (item: SearchResult) => void;
}) {
  const { found, current, retry } = useSearch(text, { kinds: offer, createdBy: null });
  if (!found) {
    return <Loader size="sm" aria-label="Searching" />;
  }
  if (found.error) {
    return (
      <Callout kind="error" title="Search didn’t work">
        <Stack gap="xs" align="flex-start">
          <Text size="sm">{found.error}</Text>
          <Button size="xs" variant="default" onClick={retry}>
            Try again
          </Button>
        </Stack>
      </Callout>
    );
  }
  const results = found.results.filter((item) => item.id !== exclude && targetKinds[item.kind]);
  if (results.length === 0) {
    return (
      <Text size="sm" c="dimmed">
        {text.trim() ? 'Nothing in Glint matches.' : 'Nothing to link to yet.'}
      </Text>
    );
  }
  return (
    <ScrollArea.Autosize mah={280} type="auto" style={{ opacity: current ? 1 : 0.6 }}>
      <Stack gap={0}>
        {results.map((item) => {
          const look = kinds[item.kind as Kind];
          return (
            <NavLink
              key={item.id}
              component="button"
              type="button"
              label={item.name}
              description={[look.label, item.folderPath.join(' / ')].filter(Boolean).join(' · ')}
              leftSection={createElement(look.iconOf(item.chartType), { size: 16 })}
              onClick={() => onChoose(item)}
            />
          );
        })}
      </Stack>
    </ScrollArea.Autosize>
  );
}
