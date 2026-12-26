import { timestampDate } from '@bufbuild/protobuf/wkt';
import { Anchor, Card, Stack, Table, Text, Title } from '@mantine/core';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';

import { folderClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { Callout } from '../../components/Callout';
import { chartIconOf } from '../../components/chartIcons';
import { DashboardIcon, DocumentIcon, FolderIcon } from '../../components/icons';
import { SharedKind } from '../../gen/glint/v1/folder_pb';
import type { BookmarkTarget } from '../bookmarks/bookmarksSlice';
import { LoadingStatus, RowsOutline } from './BrowseOutline';
import { Row } from './BrowseRow';
import { chartKind } from './useCharts';

/** Shared with me's place in Browse's addresses, as /browse/shared. Folder ids are UUIDs, so it can't be one. */
export const sharedWithMe = 'shared';

/** Something shared with the user. */
interface Shared {
  kind: 'chart' | 'dashboard' | 'document' | 'folder';
  id: string;
  name: string;
  chartType: string;
  sharedBy: string;
  sharedAt: Date | null;
}

const kinds: Partial<Record<SharedKind, Shared['kind']>> = {
  [SharedKind.CHART]: 'chart',
  [SharedKind.DASHBOARD]: 'dashboard',
  [SharedKind.DOCUMENT]: 'document',
  [SharedKind.FOLDER]: 'folder',
};

const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

const pages = { chart: 'charts', dashboard: 'dashboards', document: 'documents', folder: 'browse' };

const pathOf = ({ kind, id }: Shared) => `/${pages[kind]}/${id}`;

const kindOf = (item: Shared) =>
  item.kind === 'folder'
    ? 'Folder'
    : item.kind === 'dashboard'
      ? 'Dashboard'
      : item.kind === 'document'
        ? 'Document'
        : chartKind(item.chartType);

function iconOf(item: Shared) {
  if (item.kind === 'folder') {
    return <FolderIcon />;
  }
  if (item.kind === 'dashboard') {
    return <DashboardIcon />;
  }
  if (item.kind === 'document') {
    return <DocumentIcon />;
  }
  const Icon = chartIconOf(item.chartType);
  return <Icon />;
}

/** The charts, dashboards, documents, and folders shared with the user, newest first, so they can always get to them. */
export function SharedWithMe() {
  const [items, setItems] = useState<Shared[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    folderClient.listShared({}).then(
      (res) =>
        setItems(
          res.items.flatMap((item) => {
            const kind = kinds[item.kind];
            return kind
              ? [
                  {
                    kind,
                    id: item.id,
                    name: item.name,
                    chartType: item.chartType,
                    sharedBy: item.sharedBy,
                    sharedAt: item.sharedAt ? timestampDate(item.sharedAt) : null,
                  },
                ]
              : [];
          }),
        ),
      (failure: unknown) => setError(errorMessage(failure)),
    );
  }, []);

  return (
    <Stack>
      <div>
        <Title order={2}>Shared with me</Title>
        <Text size="sm" c="dimmed">
          Charts, dashboards, documents, and folders people have shared with you, newest first.
        </Text>
      </div>
      {items === null && !error && <LoadingStatus label="Loading what’s shared with you" />}
      {error ? (
        <Callout kind="error">{error}</Callout>
      ) : items?.length === 0 ? (
        <Card withBorder>
          <Text c="dimmed" size="sm">
            Nothing has been shared with you yet.
          </Text>
        </Card>
      ) : (
        <Table aria-label="Shared with me" verticalSpacing="sm">
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Name</Table.Th>
              <Table.Th>Kind</Table.Th>
              <Table.Th>Shared</Table.Th>
              <Table.Th aria-label="Actions" />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {items === null && <RowsOutline />}
            {items?.map((item) => {
              const target: BookmarkTarget = { kind: item.kind, id: item.id, name: item.name };
              return (
                <Row
                  key={`${item.kind}:${item.id}`}
                  to={pathOf(item)}
                  icon={iconOf(item)}
                  name={
                    <Anchor component={Link} to={pathOf(item)}>
                      {item.name}
                    </Anchor>
                  }
                  kind={kindOf(item)}
                  saved={[item.sharedBy && `By ${item.sharedBy}`, item.sharedAt && when.format(item.sharedAt)]
                    .filter(Boolean)
                    .join(', ')}
                  bookmark={target}
                >
                  {null}
                </Row>
              );
            })}
          </Table.Tbody>
        </Table>
      )}
    </Stack>
  );
}
