import { chartIconOf } from '../../components/chartIcons';
import { DashboardIcon, DocumentIcon, FolderIcon } from '../../components/icons';
import type { Bookmark } from './bookmarksSlice';

const pages = { chart: 'charts', dashboard: 'dashboards', document: 'documents', folder: 'browse' };

/** Where a bookmark leads. */
export const bookmarkPath = ({ kind, id }: Bookmark) => `/${pages[kind]}/${id}`;

export const bookmarkIconOf = ({ kind, chartType }: Bookmark) =>
  kind === 'folder'
    ? FolderIcon
    : kind === 'dashboard'
      ? DashboardIcon
      : kind === 'document'
        ? DocumentIcon
        : chartIconOf(chartType);
