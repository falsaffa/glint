import { ActionIcon, Button, CheckIcon, Group, Loader, Modal, Select, Stack, Table, Text, Title, Tooltip } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useEffect, useState } from 'react';

import { chartClient, dashboardClient, documentClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { Callout } from '../../components/Callout';
import type { FolderGrant, ItemSharing } from '../../gen/glint/v1/folder_pb';
import { AddPrincipal } from './AddPrincipal';
import { accessFromProto, accessName, accessToProto, atLeast, type Access } from './foldersSlice';
import { groupsThenUsers, Who, type Grant } from './ShareDialog';
import { principalFromProto, principalKey, principalToProto, type Principal } from './sharing';

/** Something shared on its own, apart from its folder. */
export interface SharedItem {
  kind: 'chart' | 'dashboard' | 'document';
  id: string;
  name: string;
}

interface Loaded {
  grants: Grant[];
  /** As it was loaded, to tell whether Save changed anything. */
  saved: Grant[];
  fromFolder: Grant[];
  /** The most the user can share it as. */
  canGrant: Access;
}

/** A chart, dashboard, or document has no Admin. */
const levels: Access[] = ['viewer', 'editor'];

const above = (level: Access, than: Access) => atLeast(level, than) && level !== than;

const grants = (list: FolderGrant[]): Grant[] =>
  list.map((g) => ({ principal: principalFromProto(g.principal), level: accessFromProto(g.level) }));

function load(item: SharedItem): Promise<ItemSharing | undefined> {
  if (item.kind === 'document') {
    return documentClient.getDocumentGrants({ documentId: item.id }).then((res) => res.sharing);
  }
  return item.kind === 'chart'
    ? chartClient.getChartGrants({ chartId: item.id }).then((res) => res.sharing)
    : dashboardClient.getDashboardGrants({ dashboardId: item.id }).then((res) => res.sharing);
}

function save(item: SharedItem, list: Grant[]): Promise<unknown> {
  const wire = list.map((g) => ({ principal: principalToProto(g.principal), level: accessToProto(g.level) }));
  if (item.kind === 'document') {
    return documentClient.setDocumentGrants({ documentId: item.id, grants: wire });
  }
  return item.kind === 'chart'
    ? chartClient.setChartGrants({ chartId: item.id, grants: wire })
    : dashboardClient.setDashboardGrants({ dashboardId: item.id, grants: wire });
}

const levelsOf = (list: Grant[]) => new Map(list.map((g) => [principalKey(g.principal), g.level]));

/** Whether anyone gained access they didn't have here, or a grant went away or down. */
function changes(before: Grant[], after: Grant[]): { gained: boolean; changed: boolean } {
  const was = levelsOf(before);
  const now = levelsOf(after);
  const gained = [...now].some(([key, level]) => above(level, was.get(key) ?? 'none'));
  const changed = gained || was.size !== now.size || [...was].some(([key, level]) => now.get(key) !== level);
  return { gained, changed };
}

interface Props {
  item: SharedItem;
  onClose: () => void;
}

/**
 * Shares a chart or dashboard on its own. Anyone who can open it can share it,
 * up to their own access, and change only grants at or below that.
 */
export function ItemShareDialog({ item, onClose }: Props) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const what = item.kind;

  useEffect(() => {
    load(item).then(
      (sharing) =>
        setLoaded({
          grants: grants(sharing?.grants ?? []),
          saved: grants(sharing?.grants ?? []),
          fromFolder: grants(sharing?.fromFolder ?? []),
          canGrant: sharing ? accessFromProto(sharing.canGrant) : 'none',
        }),
      (failure: unknown) => setLoadError(errorMessage(failure)),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- it loads once for the item.
  }, [item.kind, item.id]);

  // What the folder gives them already, which a grant here can't go below.
  const floor = (principal: Principal): Access =>
    loaded?.fromFolder.find((g) => principalKey(g.principal) === principalKey(principal))?.level ?? 'none';
  const canChange = (level: Access) => loaded !== null && atLeast(loaded.canGrant, level);
  // Someone new gets more than their folder gives, up to the user's own access.
  const offeredNew = (principal: Principal): Access[] =>
    levels.filter((level) => canChange(level) && above(level, floor(principal)));
  // An existing grant can move within the same bounds, and keeps its level as a choice.
  const offeredFor = (grant: Grant): Access[] =>
    levels.filter(
      (level) => level === grant.level || (canChange(level) && atLeast(level, floor(grant.principal))),
    );
  const change = (list: Grant[]) => loaded && setLoaded({ ...loaded, grants: list });

  const submit = async () => {
    if (!loaded) {
      return;
    }
    const { gained, changed } = changes(loaded.saved, loaded.grants);
    if (!changed) {
      onClose();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await save(item, loaded.grants);
      const Kind = { chart: 'Chart', dashboard: 'Dashboard', document: 'Document' }[what];
      notifications.show({
        title: gained ? `${Kind} shared` : 'Sharing changed',
        message: item.name,
        color: 'green',
        icon: <CheckIcon size={12} />,
      });
      onClose();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal opened onClose={onClose} title={`Share ${item.name}`} size="lg">
      {loaded === null ? (
        loadError ? (
          <Callout kind="error">{loadError}</Callout>
        ) : (
          <Loader size="sm" aria-label="Loading who has access" />
        )
      ) : (
        <Stack>
          <AddPrincipal
            taken={
              new Set([
                ...loaded.grants.map((g) => principalKey(g.principal)),
                // Nothing here would give them more than they have.
                ...loaded.fromFolder.filter((g) => offeredNew(g.principal).length === 0).map((g) => principalKey(g.principal)),
              ])
            }
            offered={offeredNew}
            onAdd={(principal, level) => change([...loaded.grants, { principal, level }])}
          />
          <Text size="xs" c="dimmed">
            {loaded.canGrant === 'viewer'
              ? `You can view this ${what}, so you can share it as Viewer.`
              : `People you share it with can open this ${what} without its folder. Moving or deleting it still needs its folder.`}
          </Text>
          {loaded.grants.length === 0 ? (
            <Text size="sm" c="dimmed">
              This {what} isn’t shared on its own with anyone.
            </Text>
          ) : (
            <Table aria-label={`Access to this ${what}`} withRowBorders={false} verticalSpacing="xs">
              <Table.Tbody>
                {groupsThenUsers(loaded.grants, 3, (grant) => {
                  const key = principalKey(grant.principal);
                  const locked = !canChange(grant.level);
                  return (
                    <Table.Tr key={key}>
                      <Table.Td>
                        <Who principal={grant.principal} level={grant.level} />
                      </Table.Td>
                      <Table.Td w={150}>
                        {locked ? (
                          <Tooltip label="Only someone with Editor access can change this">
                            <Text size="sm">{accessName[grant.level]}</Text>
                          </Tooltip>
                        ) : (
                          <Select
                            aria-label={`Access for ${grant.principal.name}`}
                            data={offeredFor(grant).map((level) => ({ value: level, label: accessName[level] }))}
                            value={grant.level}
                            allowDeselect={false}
                            onChange={(level) =>
                              level &&
                              change(
                                loaded.grants.map((g) =>
                                  principalKey(g.principal) === key ? { ...g, level: level as Access } : g,
                                ),
                              )
                            }
                          />
                        )}
                      </Table.Td>
                      <Table.Td w={1}>
                        {!locked && (
                          <Tooltip label="Remove">
                            <ActionIcon
                              variant="subtle"
                              color="gray"
                              aria-label={`Remove ${grant.principal.name}`}
                              onClick={() => change(loaded.grants.filter((g) => principalKey(g.principal) !== key))}
                            >
                              ×
                            </ActionIcon>
                          </Tooltip>
                        )}
                      </Table.Td>
                    </Table.Tr>
                  );
                })}
              </Table.Tbody>
            </Table>
          )}
          {loaded.fromFolder.length > 0 && (
            <Stack gap="xs">
              <Title order={5}>From its folder</Title>
              <Text size="xs" c="dimmed">
                These have access through the folder it’s in, which can’t be lowered here.
              </Text>
              <Table aria-label="Access from its folder" withRowBorders={false} verticalSpacing="xs">
                <Table.Tbody>
                  {groupsThenUsers(loaded.fromFolder, 2, (grant) => (
                    <Table.Tr key={principalKey(grant.principal)}>
                      <Table.Td>
                        <Who principal={grant.principal} level={grant.level} />
                      </Table.Td>
                      <Table.Td w={150}>
                        <Text size="sm">{accessName[grant.level]}</Text>
                      </Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </Stack>
          )}
          {error && <Callout kind="error">{error}</Callout>}
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              Cancel
            </Button>
            <Button loading={busy} onClick={() => void submit()}>
              Save
            </Button>
          </Group>
        </Stack>
      )}
    </Modal>
  );
}
