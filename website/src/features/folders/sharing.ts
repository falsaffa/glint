import { create } from '@bufbuild/protobuf';

import { folderClient } from '../../api/clients';
import { PrincipalSchema, type Principal as WirePrincipal } from '../../gen/glint/v1/folder_pb';
import { Role } from '../../gen/glint/v1/session_pb';
import { roleFromProto, type UserRole } from '../session/sessionSlice';
import { accessFromProto, accessName, type Access } from './foldersSlice';

/** A user or a group that can be granted access to a folder. */
export interface Principal {
  kind: 'user' | 'group';
  id: string;
  name: string;
  /** Empty for a group. */
  email: string;
  /** Null for a group. */
  role: UserRole | null;
  /** Whether it's the Everyone group. */
  everyone: boolean;
}

export const principalKey = (principal: Principal) => `${principal.kind}:${principal.id}`;

export function principalFromProto(principal: WirePrincipal | undefined): Principal {
  const group = principal?.who.case === 'groupId';
  return {
    kind: group ? 'group' : 'user',
    id: principal?.who.value ?? '',
    name: principal?.name ?? '',
    email: principal?.email ?? '',
    role: group || !principal || principal.role === Role.UNSPECIFIED ? null : roleFromProto(principal.role),
    everyone: principal?.everyone ?? false,
  };
}

export function principalToProto(principal: Principal): WirePrincipal {
  return create(PrincipalSchema, {
    who: principal.kind === 'group' ? { case: 'groupId', value: principal.id } : { case: 'userId', value: principal.id },
  });
}

/** Who would gain or lose access if something moved. */
export interface AccessChange {
  principal: Principal;
  before: Access;
  after: Access;
}

/** What's moving, and where from: a folder's id, or empty for the top level. */
export interface Moving {
  /** The folder being moved, or undefined for a chart, a dashboard, or a document. */
  folderId?: string;
  /** The chart, dashboard, or document being moved, whose own grants go with it. */
  item?: { kind: 'chart' | 'dashboard' | 'document'; id: string };
  from: string;
}

export async function previewMove({ folderId, item, from }: Moving, to: string): Promise<AccessChange[]> {
  const { changes } = await folderClient.previewMove({
    folderId: folderId ?? '',
    chartId: item?.kind === 'chart' ? item.id : '',
    dashboardId: item?.kind === 'dashboard' ? item.id : '',
    documentId: item?.kind === 'document' ? item.id : '',
    fromFolderId: from,
    toFolderId: to,
  });
  return changes.map((change) => ({
    principal: principalFromProto(change.principal),
    before: accessFromProto(change.before),
    after: accessFromProto(change.after),
  }));
}

/** One line saying how a move changes someone's access, such as "Everyone gains Viewer access". */
export function describeChange({ principal, before, after }: AccessChange): string {
  if (before === 'none') {
    return `${principal.name} gains ${accessName[after]} access`;
  }
  if (after === 'none') {
    return `${principal.name} loses access`;
  }
  return `${principal.name} goes from ${accessName[before]} to ${accessName[after]}`;
}

/** Why someone's role keeps them below a grant, or null if it doesn't. */
export function roleCap(principal: Principal, level: Access): string | null {
  return principal.role === 'viewer' && level !== 'viewer' && level !== 'none' ? 'Viewer role: can only view' : null;
}

/**
 * Splits grants into groups, with Everyone first, then users, each by name, so
 * lists of who has access read the same way everywhere.
 */
export function byKind<T extends { principal: Principal }>(items: T[]): { groups: T[]; users: T[] } {
  const sorted = [...items].sort(
    (a, b) =>
      Number(b.principal.everyone) - Number(a.principal.everyone) ||
      a.principal.name.localeCompare(b.principal.name, undefined, { sensitivity: 'base' }),
  );
  return {
    groups: sorted.filter((item) => item.principal.kind === 'group'),
    users: sorted.filter((item) => item.principal.kind === 'user'),
  };
}
