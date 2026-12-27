import type { UseFormReturnType } from '@mantine/form';

import { ConnectionKind, SslMode } from '../../gen/glint/v1/connection_pb';
import type { Connection } from './connectionsSlice';
import { readServiceAccountKey } from './serviceAccountKey';

const gigabyte = 2 ** 30;
/** What a new BigQuery connection's queries can read. */
const defaultGigabytes = 100;
/** How many queries a new connection runs at once, except to BigQuery. */
const defaultQueriesAtOnce = 8;
export const mostQueriesAtOnce = 100;
/** BigQuery charges for at least 10 MB. */
const leastGigabytes = 0.01;

export function commonValues(existing?: Connection) {
  return {
    kind: existing?.kind ?? ('postgres' as Connection['kind']),
    name: existing?.name ?? '',
    timeZone: existing?.timeZone || 'UTC',
  };
}

type ServerKind = Exclude<Connection['kind'], 'bigquery'>;

/** What differs between the kinds that have a server. A new connection always uses SSL, unless an admin chooses otherwise. */
export const serverStarts: Record<ServerKind, { port: number | string; database: string; sslMode: string }> = {
  postgres: { port: 5432, database: '', sslMode: String(SslMode.REQUIRE) },
  clickhouse: { port: 8443, database: 'default', sslMode: String(SslMode.VERIFY_FULL) },
};

/** For Postgres and ClickHouse. A new one starts as Postgres. */
export function serverValues(existing?: Connection) {
  return {
    host: existing?.host ?? '',
    port: existing?.port || serverStarts.postgres.port,
    database: existing?.database ?? serverStarts.postgres.database,
    username: existing?.username ?? '',
    password: '',
    sslMode: existing?.sslMode ? String(existing.sslMode) : serverStarts.postgres.sslMode,
    queriesAtOnce: (existing?.queriesAtOnce || defaultQueriesAtOnce) as number | string,
  };
}

export function bigQueryValues(existing?: Connection) {
  const limit = existing?.bigquery?.maxQueryBytes;
  return {
    /** The key file's text. It stays in the form, and never goes into Redux. */
    serviceAccountKey: '',
    project: existing?.bigquery?.project ?? '',
    /** Empty means no limit. */
    maxGigabytes: (limit === undefined ? defaultGigabytes : limit === 0 ? '' : limit / gigabyte) as number | string,
  };
}

export type FormValues = ReturnType<typeof commonValues> &
  ReturnType<typeof serverValues> &
  ReturnType<typeof bigQueryValues>;
export type ConnectionForm = UseFormReturnType<FormValues>;

export function validate(values: FormValues, existing?: Connection) {
  const name = values.name.trim() ? null : 'Enter a name';
  if (values.kind !== 'bigquery') {
    const atOnce = Number(values.queriesAtOnce);
    return {
      name,
      host: values.host.trim() ? null : 'Enter a host',
      port: Number(values.port) >= 1 ? null : 'Enter a port',
      database: values.database ? null : 'Enter a database',
      username: values.username ? null : 'Enter a username',
      queriesAtOnce: atOnce >= 1 && atOnce <= mostQueriesAtOnce ? null : `Enter a number from 1 to ${mostQueriesAtOnce}`,
    };
  }
  const key = readServiceAccountKey(values.serviceAccountKey);
  const keepsKey = existing !== undefined && values.serviceAccountKey.trim() === '';
  return {
    name,
    serviceAccountKey: keepsKey || key.ok ? null : key.problem,
    project: values.project.trim() ? null : "Enter the project's ID",
    maxGigabytes:
      values.maxGigabytes === '' || Number(values.maxGigabytes) >= leastGigabytes
        ? null
        : 'Enter at least 0.01 GB, or leave it empty for no limit',
  };
}

/** What the API takes, with only the fields of the connection's kind. */
export function toInput(values: FormValues, existing?: Connection) {
  const { name, timeZone } = values;
  if (values.kind !== 'bigquery') {
    const { host, port, database, username, password, sslMode, queriesAtOnce } = values;
    return {
      name,
      timeZone,
      kind: values.kind === 'clickhouse' ? ConnectionKind.CLICKHOUSE : ConnectionKind.POSTGRES,
      host,
      port: Number(port),
      database,
      username,
      password,
      sslMode: Number(sslMode) as SslMode,
      queriesAtOnce: Number(queriesAtOnce),
    };
  }
  // A limit that wasn't edited stays exactly as it was.
  const stored = existing?.bigquery?.maxQueryBytes;
  const edited = values.maxGigabytes !== bigQueryValues(existing).maxGigabytes;
  const bytes = stored !== undefined && !edited ? stored : Math.round(Number(values.maxGigabytes) * gigabyte);
  return {
    name,
    timeZone,
    kind: ConnectionKind.BIGQUERY,
    bigquery: {
      project: values.project.trim(),
      serviceAccountKey: values.serviceAccountKey.trim(),
      maxQueryBytes: BigInt(bytes),
    },
  };
}
