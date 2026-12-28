import type { UseFormReturnType } from '@mantine/form';

import { ConnectionKind, MongoReadFrom, MongoTls, SslMode } from '../../gen/glint/v1/connection_pb';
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

/**
 * What differs between the kinds that have a server. A new connection always uses SSL, unless an admin chooses otherwise.
 * MongoDB's address has its ports, and its TLS is its own.
 */
export const serverStarts: Record<ServerKind, { port: number | string; database: string; sslMode: string }> = {
  postgres: { port: 5432, database: '', sslMode: String(SslMode.REQUIRE) },
  clickhouse: { port: 8443, database: 'default', sslMode: String(SslMode.VERIFY_FULL) },
  mongodb: { port: '', database: '', sslMode: '' },
};

/** Whether a connection is to a host and port, with an SSL mode. */
export const hasHost = (kind: Connection['kind']) => kind === 'postgres' || kind === 'clickhouse';

/** For Postgres and ClickHouse, and in part MongoDB. A new one starts as Postgres. */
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

/** MongoDB also uses serverValues' database, username, password, and queries at once. */
export function mongoValues(existing?: Connection) {
  const stored = existing?.mongodb;
  return {
    address: stored?.address ?? '',
    authDatabase: stored?.authDatabase || 'admin',
    tls: String(stored?.tls || MongoTls.VERIFY),
    readFrom: String(stored?.readFrom || MongoReadFrom.SECONDARY_PREFERRED),
    replicaSet: stored?.replicaSet ?? '',
  };
}

export const isSrv = (address: string) => address.trim().toLowerCase().startsWith('mongodb+srv://');

export type FormValues = ReturnType<typeof commonValues> &
  ReturnType<typeof serverValues> &
  ReturnType<typeof bigQueryValues> &
  ReturnType<typeof mongoValues>;
export type ConnectionForm = UseFormReturnType<FormValues>;

export function validate(values: FormValues, existing?: Connection) {
  const name = values.name.trim() ? null : 'Enter a name';
  if (hasHost(values.kind)) {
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
  if (values.kind === 'mongodb') {
    const atOnce = Number(values.queriesAtOnce);
    const stored = existing?.mongodb;
    // The server refuses the stored password for another server, so it's asked for again.
    const moved =
      stored &&
      (values.address.trim() !== stored.address ||
        Number(values.tls) !== stored.tls ||
        values.replicaSet.trim() !== stored.replicaSet);
    return {
      name,
      address: values.address.trim() ? null : 'Enter the address',
      database: values.database.trim() ? null : 'Enter the database to read',
      username: values.username ? null : 'Enter a username',
      password:
        values.password !== ''
          ? null
          : !existing
            ? 'Enter the password'
            : moved
              ? 'Enter the password again, because the address, replica set, or TLS changed'
              : null,
      tls:
        isSrv(values.address) && Number(values.tls) !== MongoTls.VERIFY
          ? 'A mongodb+srv:// address always checks the server’s certificate'
          : null,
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
  if (hasHost(values.kind)) {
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
  if (values.kind === 'mongodb') {
    const { address, username, password, database, authDatabase, tls, readFrom, replicaSet, queriesAtOnce } = values;
    return {
      name,
      timeZone,
      kind: ConnectionKind.MONGODB,
      queriesAtOnce: Number(queriesAtOnce),
      mongodb: {
        address: address.trim(),
        username,
        password,
        database: database.trim(),
        authDatabase: authDatabase.trim(),
        tls: Number(tls) as MongoTls,
        readFrom: Number(readFrom) as MongoReadFrom,
        replicaSet: replicaSet.trim(),
      },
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
