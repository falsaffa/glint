import type { ComponentType } from 'react';

import { chartIconOf } from '../../components/chartIcons';
import { ContextIcon, DashboardIcon, DocumentIcon, FolderIcon } from '../../components/icons';
import { SearchKind } from '../../gen/glint/v1/search_pb';

export type Kind = Exclude<SearchKind, SearchKind.UNSPECIFIED>;

interface KindLook {
  label: string;
  plural: string;
  /** Where one opens, without its ID. */
  path: string;
  iconOf: (chartType: string) => ComponentType<{ size?: number }>;
}

/**
 * How search shows each kind of thing it finds, in the order of its filters. A
 * new SearchKind is a type error here until it has a look of its own.
 */
export const kinds: Record<Kind, KindLook> = {
  [SearchKind.CHART]: { label: 'Chart', plural: 'Charts', path: '/charts', iconOf: chartIconOf },
  [SearchKind.DASHBOARD]: {
    label: 'Dashboard',
    plural: 'Dashboards',
    path: '/dashboards',
    iconOf: () => DashboardIcon,
  },
  [SearchKind.FOLDER]: { label: 'Folder', plural: 'Folders', path: '/browse', iconOf: () => FolderIcon },
  [SearchKind.DOCUMENT]: {
    label: 'Document',
    plural: 'Documents',
    path: '/documents',
    iconOf: () => DocumentIcon,
  },
  [SearchKind.CONTEXT]: { label: 'Context', plural: 'Context', path: '/context', iconOf: () => ContextIcon },
};
