import { Text } from '@mantine/core';
import type { ReactNode } from 'react';

import {
  AuditAction,
  AuditActorKind,
  AuditKind,
  AuditOutcome,
  AuditTargetKind,
  type AuditEvent,
  type AuditTarget,
} from '../../gen/glint/v1/audit_pb';

/** What the log can be filtered by, as the address and the page name them. */
export const kinds = {
  'signing-in': { kind: AuditKind.SIGN_IN, label: 'Signing in' },
  people: { kind: AuditKind.PEOPLE, label: 'Users and groups' },
  content: { kind: AuditKind.CONTENT, label: 'Changes to content' },
  opened: { kind: AuditKind.OPENED, label: 'Opening content' },
  sharing: { kind: AuditKind.SHARING, label: 'Sharing' },
  connections: { kind: AuditKind.CONNECTIONS, label: 'Connections' },
  apps: { kind: AuditKind.APPS, label: 'AI apps' },
  settings: { kind: AuditKind.SETTINGS, label: 'Settings' },
  queries: { kind: AuditKind.QUERIES, label: 'Queries' },
} satisfies Record<string, { kind: AuditKind; label: string }>;
export type KindName = keyof typeof kinds;

/** A name in a sentence. Names are what people scan for. */
const named = (name: string | undefined) => (
  <Text span inherit fw={500}>
    {name || 'Someone'}
  </Text>
);
const target = ({ target }: AuditEvent) => named(target?.name);

const nouns: Partial<Record<AuditTargetKind, string>> = {
  [AuditTargetKind.CHART]: 'chart',
  [AuditTargetKind.DASHBOARD]: 'dashboard',
  [AuditTargetKind.DOCUMENT]: 'document',
  [AuditTargetKind.FOLDER]: 'folder',
  [AuditTargetKind.CONTEXT]: 'context entry',
};
const noun = (t: AuditTarget | undefined) => nouns[t?.kind ?? AuditTargetKind.UNSPECIFIED] ?? 'item';
/** Such as "the folder Finance". */
const content = (t: AuditTarget | undefined) => (
  <>
    the {noun(t)} {named(t?.name)}
  </>
);

/** Whose something is: "their" when people do it to themselves. */
const whose = ({ actor, target }: AuditEvent) =>
  actor?.id && actor.id === target?.id ? 'their' : <>{named(target?.name)}’s</>;

const roleIn = (role: string | undefined) => (role ? `${/^[AE]/.test(role) ? 'an' : 'a'} ${role}` : 'a user');
const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

/**
 * Words a change to who has something, when it's one person or group that got
 * it, lost it, or has it at another level. Otherwise it only says that it changed.
 */
function sharing(
  { changes }: AuditEvent,
  words: { given: (who: ReactNode) => ReactNode; taken: (who: ReactNode) => ReactNode; changed: ReactNode },
) {
  const [one] = changes;
  if (changes.length !== 1 || !one || (one.before && one.after)) {
    return words.changed;
  }
  return one.after ? words.given(named(one.what)) : words.taken(named(one.what));
}

interface Wording {
  /** What they did, to follow their name. */
  says: ReactNode;
  /** More, shown quietly after it. The entry's own detail unless this says otherwise. */
  note?: string;
}

/** What each action says. Every action must be here, or this doesn't compile. */
const wording: Record<AuditAction, (e: AuditEvent) => Wording> = {
  [AuditAction.UNSPECIFIED]: () => ({ says: 'did something this page doesn’t know yet. Reload it' }),

  [AuditAction.SIGNED_IN]: (e) => ({ says: `signed in ${lowerFirst(e.detail)}`, note: '' }),
  [AuditAction.SIGNED_OUT]: () => ({ says: 'signed out' }),
  [AuditAction.SIGN_IN_REFUSED]: () => ({ says: 'couldn’t sign in' }),
  [AuditAction.PASSKEY_ADDED]: () => ({ says: 'added a passkey' }),
  [AuditAction.PASSKEY_REMOVED]: () => ({ says: 'removed a passkey' }),
  [AuditAction.IDENTITY_LINKED]: (e) => ({ says: <>linked their account at {target(e)}</> }),
  [AuditAction.IDENTITY_UNLINKED]: (e) => ({ says: <>unlinked their account at {target(e)}</> }),
  [AuditAction.SIGN_IN_LINK_CREATED]: (e) => ({ says: <>made a sign-in link for {target(e)}</> }),
  [AuditAction.SETUP_LINK_CREATED]: () => ({ says: 'made a setup link' }),

  [AuditAction.USER_JOINED]: () => ({ says: 'joined Glint' }),
  [AuditAction.USER_ADDED]: (e) => ({ says: <>added {target(e)}</> }),
  [AuditAction.USER_ROLE_CHANGED]: (e) => ({
    says: (
      <>
        made {target(e)} {roleIn(e.changes[0]?.after)}
      </>
    ),
    note: e.changes[0]?.before && `Was ${roleIn(e.changes[0].before)}`,
  }),
  [AuditAction.USER_GROUPS_CHANGED]: (e) => ({ says: <>changed {whose(e)} groups</> }),
  [AuditAction.USER_DETAILS_CHANGED]: (e) => ({
    says: (
      <>
        changed {whose(e)} {e.changes.map(({ what }) => what.toLowerCase()).join(' and ') || 'details'}
      </>
    ),
  }),
  [AuditAction.USER_DEACTIVATED]: (e) => ({ says: <>deactivated {target(e)}</> }),
  [AuditAction.USER_REACTIVATED]: (e) => ({ says: <>reactivated {target(e)}</> }),
  [AuditAction.USER_MANAGED]: (e) => ({ says: <>started managing {target(e)}</> }),
  [AuditAction.USER_UNMANAGED]: (e) => ({ says: <>stopped managing {target(e)}</> }),
  [AuditAction.INVITATION_CREATED]: (e) => ({ says: <>invited {target(e)}</> }),
  [AuditAction.INVITATION_CHANGED]: (e) => ({ says: <>changed {target(e)}’s invitation</> }),
  [AuditAction.INVITATION_RESENT]: (e) => ({ says: <>sent {target(e)}’s invitation again</> }),
  [AuditAction.INVITATION_LINK_CREATED]: (e) => ({ says: <>made a link for {target(e)}’s invitation</> }),
  [AuditAction.INVITATION_REVOKED]: (e) => ({ says: <>revoked {target(e)}’s invitation</> }),
  [AuditAction.GROUP_CREATED]: (e) => ({ says: <>created the group {target(e)}</> }),
  [AuditAction.GROUP_RENAMED]: (e) => ({
    says: (
      <>
        renamed the group {named(e.changes[0]?.before)} to {target(e)}
      </>
    ),
  }),
  [AuditAction.GROUP_DELETED]: (e) => ({ says: <>deleted the group {target(e)}</> }),
  [AuditAction.GROUP_MEMBERS_CHANGED]: (e) => {
    const [one] = e.changes;
    if (e.changes.length !== 1 || !one) {
      return { says: <>changed who’s in {target(e)}</> };
    }
    return {
      says: one.after ? (
        <>
          added {named(one.after)} to {target(e)}
        </>
      ) : (
        <>
          removed {named(one.before)} from {target(e)}
        </>
      ),
    };
  },

  [AuditAction.CONTENT_CREATED]: (e) => ({ says: <>created {content(e.target)}</> }),
  [AuditAction.CONTENT_CHANGED]: (e) => ({ says: <>changed {content(e.target)}</> }),
  [AuditAction.CONTENT_RENAMED]: (e) => ({
    says: (
      <>
        renamed the {noun(e.target)} {named(e.changes[0]?.before)} to {target(e)}
      </>
    ),
  }),
  [AuditAction.CONTENT_MOVED]: (e) => ({
    says: (
      <>
        moved {content(e.target)} to {named(e.changes[0]?.after)}
      </>
    ),
  }),
  [AuditAction.CONTENT_DELETED]: (e) => ({ says: <>deleted {content(e.target)}</> }),
  [AuditAction.CONTENT_ARCHIVED]: (e) => ({ says: <>archived {content(e.target)}</> }),
  [AuditAction.CONTENT_RESTORED]: (e) => ({ says: <>restored {content(e.target)}</> }),
  [AuditAction.CONTENT_OPENED]: (e) => ({ says: <>opened {content(e.target)}</> }),
  [AuditAction.CONTENT_SHARED]: (e) => ({
    says: sharing(e, {
      given: (who) => (
        <>
          shared {content(e.target)} with {who}
        </>
      ),
      taken: (who) => (
        <>
          stopped sharing {content(e.target)} with {who}
        </>
      ),
      changed: <>changed who can open {content(e.target)}</>,
    }),
  }),

  [AuditAction.CONTEXT_SUGGESTED]: (e) => ({ says: <>made a suggestion about {content(e.target)}</> }),
  [AuditAction.CONTEXT_SUGGESTION_DECLINED]: (e) => ({ says: <>declined a suggestion about {content(e.target)}</> }),
  [AuditAction.CONTEXT_SUGGESTION_WITHDRAWN]: (e) => ({ says: <>withdrew their suggestion about {content(e.target)}</> }),

  [AuditAction.CONNECTION_CREATED]: (e) => ({ says: <>added the connection {target(e)}</> }),
  [AuditAction.CONNECTION_CHANGED]: (e) => ({ says: <>changed the connection {target(e)}</> }),
  [AuditAction.CONNECTION_DELETED]: (e) => ({ says: <>deleted the connection {target(e)}</> }),
  [AuditAction.CONNECTION_SYNCED]: (e) => ({ says: <>synced the schema of {target(e)}</> }),
  [AuditAction.CONNECTION_SHARED]: (e) => ({
    says: sharing(e, {
      given: (who) => (
        <>
          let {who} query {target(e)}
        </>
      ),
      taken: (who) => (
        <>
          stopped {who} from querying {target(e)}
        </>
      ),
      changed: <>changed who can query {target(e)}</>,
    }),
  }),

  [AuditAction.APP_CONNECTED]: (e) => ({ says: <>connected the AI app {target(e)}</> }),
  [AuditAction.APP_DISCONNECTED]: (e) => ({ says: <>disconnected the AI app {target(e)}</> }),

  [AuditAction.SETTINGS_CHANGED]: (e) => ({
    says: e.target?.name === 'Chart colors' ? 'changed the chart colors' : <>changed the {target(e)} settings</>,
  }),
  [AuditAction.PROVIDER_CREATED]: (e) => ({ says: <>added the identity provider {target(e)}</> }),
  [AuditAction.PROVIDER_CHANGED]: (e) => ({ says: <>changed the identity provider {target(e)}</> }),
  [AuditAction.PROVIDER_DELETED]: (e) => ({ says: <>removed the identity provider {target(e)}</> }),
  [AuditAction.SCIM_TOKEN_CREATED]: (e) => ({ says: <>made a SCIM token for {target(e)}</> }),
  [AuditAction.SCIM_CHANGED]: (e) => ({ says: <>changed SCIM for {target(e)}</> }),
  [AuditAction.SCIM_TURNED_OFF]: (e) => ({ says: <>turned off SCIM for {target(e)}</> }),
  [AuditAction.AUDIT_TURNED_ON]: () => ({ says: 'turned on the audit log' }),
  [AuditAction.AUDIT_TURNED_OFF]: () => ({ says: 'turned off the audit log' }),
  [AuditAction.AUDIT_CHANGED]: () => ({ says: 'changed the audit log’s options' }),

  [AuditAction.QUERY_RUN]: (e) => ({
    says: (
      <>
        {e.query?.outcome === AuditOutcome.REFUSED
          ? 'tried to query'
          : e.query?.keptFrom
            ? 'saw a kept result from'
            : 'ran a query on'}{' '}
        {target(e)}
        {e.query?.for?.id && <> for {content(e.query.for)}</>}
      </>
    ),
  }),
  [AuditAction.VALUES_LISTED]: (e) => ({
    says: (
      <>
        listed a column’s values in {target(e)}
        {e.query?.for?.id && <> for {content(e.query.for)}</>}
      </>
    ),
  }),
};

/** Who did it, as the log names them. */
export const actorName = ({ actor }: AuditEvent) =>
  actor?.name || actor?.email || (actor?.kind === AuditActorKind.COMMAND ? 'The glint command' : 'Someone');

/** What an entry says after the name of who did it, and a quiet note. */
export function sentence(event: AuditEvent): { says: ReactNode; note: string } {
  const { says, note } = (wording[event.action] ?? wording[AuditAction.UNSPECIFIED])(event);
  return { says, note: note ?? event.detail };
}

/** What a line says that stands for several queries, run for one chart, dashboard, or document. */
export function queriesSentence(events: AuditEvent[]) {
  const kept = events.filter((e) => e.query?.keptFrom).length;
  const ran = events.length - kept;
  const parts = [
    ran > 0 && `ran ${ran} ${ran === 1 ? 'query' : 'queries'}`,
    kept > 0 && `saw ${kept} kept ${kept === 1 ? 'result' : 'results'}`,
  ].filter(Boolean);
  return (
    <>
      {parts.join(' and ')} for {content(events[0]?.query?.for)}
    </>
  );
}

/** What one of those queries says in the list under that line: which chart it was, and where it ran. */
export const queryWithin = ({ action, detail, target, query }: AuditEvent) => ({
  says: action === AuditAction.VALUES_LISTED ? <>Values of {named(detail)}</> : detail ? named(detail) : 'Query',
  note: `${query?.keptFrom ? 'kept, from' : 'on'} ${target?.name}`,
});

/** How a query ended, if not by working. */
export const outcomes: Partial<Record<AuditOutcome, { label: string; color: string }>> = {
  [AuditOutcome.STARTED]: { label: 'Not finished', color: 'gray' },
  [AuditOutcome.FAILED]: { label: 'Failed', color: 'red' },
  [AuditOutcome.CANCELLED]: { label: 'Cancelled', color: 'gray' },
  [AuditOutcome.REFUSED]: { label: 'Refused', color: 'red' },
};

const paths: Partial<Record<AuditTargetKind, string>> = {
  [AuditTargetKind.USER]: '/settings/users',
  [AuditTargetKind.GROUP]: '/settings/groups',
  [AuditTargetKind.CHART]: '/charts',
  [AuditTargetKind.DASHBOARD]: '/dashboards',
  [AuditTargetKind.DOCUMENT]: '/documents',
  [AuditTargetKind.FOLDER]: '/browse',
  [AuditTargetKind.CONTEXT]: '/context',
  [AuditTargetKind.CONNECTION]: '/settings/connections',
};

/** The page of what an entry is about, if it has one. */
export function pathOf(t: AuditTarget | undefined): string | null {
  const path = paths[t?.kind ?? AuditTargetKind.UNSPECIFIED];
  return path && t?.id ? `${path}/${t.id}` : null;
}
