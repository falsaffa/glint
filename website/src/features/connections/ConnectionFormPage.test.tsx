import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

import { ConnectionKind, MongoReadFrom, MongoTls, SslMode, SyncState } from '../../gen/glint/v1/connection_pb';
import { renderRoutes } from '../../test-utils';
import { ConnectionFormPage } from './ConnectionFormPage';
import { readServiceAccountKey } from './serviceAccountKey';

const api = vi.hoisted(() => ({
  listConnections: vi.fn(),
  createConnection: vi.fn(),
  updateConnection: vi.fn(),
  testConnection: vi.fn(),
}));
vi.mock('../../api/clients', () => ({ connectionClient: api }));

const email = 'glint@shop-1234.iam.gserviceaccount.com';
const keyFile = { type: 'service_account', project_id: 'shop-1234', client_email: email, private_key: 'only for tests' };
const key = JSON.stringify(keyFile);

const stored = {
  id: 'c1',
  name: 'Warehouse',
  kind: ConnectionKind.BIGQUERY,
  bigquery: { project: 'shop-1234', serviceAccount: email, maxQueryBytes: 12_345_678n },
  timeZone: 'UTC',
  syncState: SyncState.SUCCEEDED,
  syncError: '',
};

beforeEach(() => {
  api.listConnections.mockReset().mockResolvedValue({ connections: [stored] });
  api.createConnection.mockReset().mockResolvedValue({});
  api.updateConnection.mockReset().mockResolvedValue({});
  api.testConnection.mockReset().mockResolvedValue({ canWrite: false, seesNothing: false });
});

const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByRole('textbox', { name: label }), { target: { value } });
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

function addBigQuery() {
  renderRoutes([{ path: '*', element: <ConnectionFormPage /> }], '/connections/new');
  fireEvent.click(screen.getByRole('radio', { name: 'BigQuery' }));
  type('Name', 'Warehouse');
}

test('adds a BigQuery connection from a pasted key, which then leaves the screen', async () => {
  addBigQuery();
  type('Service account key', key);
  expect(screen.getByText(email)).toBeTruthy();
  expect(document.body.innerHTML).not.toContain('only for tests');
  expect(screen.queryByRole('textbox', { name: 'Service account key' })).toBeNull();
  expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Project' }).value).toBe('shop-1234');

  click('Add connection');
  await waitFor(() => expect(api.createConnection).toHaveBeenCalled());
  expect(api.createConnection.mock.calls[0]![0]).toEqual({
    input: {
      name: 'Warehouse',
      timeZone: 'UTC',
      kind: ConnectionKind.BIGQUERY,
      bigquery: { project: 'shop-1234', serviceAccountKey: key, maxQueryBytes: 107_374_182_400n },
    },
  });
});

test('reads a dropped key file, and an empty limit means none', async () => {
  addBigQuery();
  const file = new File([key], 'key.json', { type: 'application/json' });
  fireEvent.drop(screen.getByRole('textbox', { name: 'Service account key' }), { dataTransfer: { files: [file] } });
  expect(await screen.findByText(email)).toBeTruthy();
  type('Most data one query can read', '');
  click('Add connection');
  await waitFor(() => expect(api.createConnection).toHaveBeenCalled());
  expect(api.createConnection.mock.calls[0]![0].input.bigquery.maxQueryBytes).toBe(0n);
});

test('the project follows the key until another is typed', () => {
  addBigQuery();
  const other = JSON.stringify({ ...keyFile, project_id: 'other-5678' });
  type('Service account key', key);
  click('Replace');
  type('Service account key', other);
  const project = screen.getByRole<HTMLInputElement>('textbox', { name: 'Project' });
  expect(project.value).toBe('other-5678');
  type('Project', 'billing-9999');
  click('Replace');
  type('Service account key', key);
  expect(project.value).toBe('billing-9999');
});

test('says what is wrong with a key, and sends nothing', () => {
  addBigQuery();
  click('Add connection');
  expect(screen.getByText("Add the service account's key")).toBeTruthy();
  type('Service account key', '{"type":"authorized_user"}');
  expect(screen.getByText(/different kind of Google credential/)).toBeTruthy();
  click('Add connection');
  expect(api.createConnection).not.toHaveBeenCalled();
});

test('warns about an account that sees nothing', async () => {
  api.testConnection.mockResolvedValue({ canWrite: false, seesNothing: true });
  addBigQuery();
  type('Service account key', key);
  click('Test connection');
  expect(await screen.findByText(/can't see any datasets/)).toBeTruthy();
});

test('editing keeps the key and an exact limit, and the kind can’t change', async () => {
  renderRoutes([{ path: '/connections/:connectionId', element: <ConnectionFormPage /> }], '/connections/c1');
  expect(await screen.findByText(email)).toBeTruthy();
  expect(screen.queryByRole('radio', { name: 'Postgres' })).toBeNull();
  click('Replace');
  click('Keep the current key');
  click('Save changes');
  await waitFor(() => expect(api.updateConnection).toHaveBeenCalled());
  expect(api.updateConnection.mock.calls[0]![0].input.bigquery).toEqual({
    project: 'shop-1234',
    serviceAccountKey: '',
    maxQueryBytes: 12_345_678n,
  });
});

test.each([
  ['nonsense', /isn't a service account key/],
  ['[]', /isn't a service account key/],
  ['{"type":"service_account"}', /missing its project/],
  [' '.repeat(20_000) + key, /too long/],
])('refuses %.30s', (text, problem) => {
  const read = readServiceAccountKey(text);
  expect(read.ok ? '' : read.problem).toMatch(problem);
});

function addPostgres() {
  renderRoutes([{ path: '*', element: <ConnectionFormPage /> }], '/connections/new');
  type('Name', 'Shop');
  type('Host', 'db.example.com');
  type('Database', 'shop');
  type('Username', 'glint_reader');
}

test('sets how many queries run at once on Postgres, from 1 to 100', async () => {
  addPostgres();
  const atOnce = screen.getByRole<HTMLInputElement>('textbox', { name: 'Queries at once' });
  expect(atOnce.value).toBe('8');
  type('Queries at once', '');
  click('Add connection');
  expect(screen.getByText('Enter a number from 1 to 100')).toBeTruthy();
  expect(api.createConnection).not.toHaveBeenCalled();
  type('Queries at once', '4');
  click('Add connection');
  await waitFor(() => expect(api.createConnection).toHaveBeenCalled());
  expect(api.createConnection.mock.calls[0]![0].input.queriesAtOnce).toBe(4);
});

test('a new Postgres connection always uses SSL, unless another mode is chosen', async () => {
  addPostgres();
  const ssl = screen.getByRole<HTMLInputElement>('combobox', { name: 'SSL' });
  expect(ssl.value).toBe('Require: always use SSL');
  fireEvent.click(ssl);
  const modes = within(screen.getByRole('listbox', { name: 'SSL', hidden: true })).getAllByRole('option', { hidden: true });
  expect(modes.map((mode) => mode.textContent)).toEqual([
    'Require: always use SSL',
    "Verify: require SSL and check the server's certificate",
    'Prefer: use SSL if the server supports it',
    'Disable: never use SSL',
  ]);
  click('Add connection');
  await waitFor(() => expect(api.createConnection).toHaveBeenCalled());
  expect(api.createConnection.mock.calls[0]![0].input.sslMode).toBe(SslMode.REQUIRE);
});

test('editing a connection keeps the SSL mode it has', async () => {
  const shop = {
    id: 'c2',
    name: 'Shop',
    kind: ConnectionKind.POSTGRES,
    host: 'db.example.com',
    port: 5432,
    database: 'shop',
    username: 'glint_reader',
    sslMode: SslMode.PREFER,
    queriesAtOnce: 8,
    timeZone: 'UTC',
    syncState: SyncState.SUCCEEDED,
    syncError: '',
  };
  api.listConnections.mockResolvedValue({ connections: [shop] });
  renderRoutes([{ path: '/connections/:connectionId', element: <ConnectionFormPage /> }], '/connections/c2');
  const ssl = await screen.findByRole<HTMLInputElement>('combobox', { name: 'SSL' });
  expect(ssl.value).toBe('Prefer: use SSL if the server supports it');
  click('Save changes');
  await waitFor(() => expect(api.updateConnection).toHaveBeenCalled());
  expect(api.updateConnection.mock.calls[0]![0].input.sslMode).toBe(SslMode.PREFER);
});

test.each([
  [5, false, 'This database lets glint_reader open 5 connections, and Glint may run 8 queries at once. Lower it to 5 or less.'],
  [1, false, 'This database lets glint_reader open 1 connection, and Glint may run 8 queries at once. Lower it to 1.'],
  [5, true, /Lower it to 5 or less. This user can change data./],
  [8, true, "This user can change data. Glint won't, but a read-only user is safer."],
])('when Postgres allows %i connections, and writing is %s, testing says so', async (mostConnections, canWrite, warning) => {
  api.testConnection.mockResolvedValue({ canWrite, seesNothing: false, mostConnections });
  addPostgres();
  click('Test connection');
  expect(await screen.findByText(warning)).toBeTruthy();
});

test('says that BigQuery has no limit on queries at once', () => {
  addBigQuery();
  expect(screen.queryByRole('textbox', { name: 'Queries at once' })).toBeNull();
  expect(screen.getByText(/Not limited for BigQuery/)).toBeTruthy();
});

const events = {
  id: 'c3',
  name: 'Events',
  kind: ConnectionKind.CLICKHOUSE,
  host: 'ch.example.com',
  port: 8443,
  database: 'default',
  username: 'glint_reader',
  sslMode: SslMode.VERIFY_FULL,
  queriesAtOnce: 8,
  timeZone: 'UTC',
  syncState: SyncState.SUCCEEDED,
  syncError: '',
};

async function editClickHouse(connection = events) {
  api.listConnections.mockResolvedValue({ connections: [connection] });
  renderRoutes([{ path: '/connections/:connectionId', element: <ConnectionFormPage /> }], '/connections/c3');
  return {
    ssl: await screen.findByRole<HTMLInputElement>('combobox', { name: 'SSL' }),
    port: screen.getByRole<HTMLInputElement>('textbox', { name: 'Port' }),
  };
}

const choose = async (ssl: HTMLElement, option: string) => {
  fireEvent.click(ssl);
  fireEvent.click(await screen.findByRole('option', { name: option, hidden: true }));
};
const verify = "Verify: require SSL and check the server's certificate";
const disable = 'Disable: never use SSL';

test('edits a ClickHouse connection, whose port follows SSL', async () => {
  const { ssl, port } = await editClickHouse();
  expect(ssl.value).toBe(verify);
  expect(screen.getByText(/CREATE USER glint_reader/)).toBeTruthy();
  expect(screen.queryByText(/sent unencrypted/)).toBeNull();
  await choose(ssl, disable);
  expect(port.value).toBe('8123');
  expect(screen.getByText(/The password and the data are sent unencrypted/)).toBeTruthy();
  // ClickHouse would get the password before Glint knew who the server is.
  expect(screen.queryByRole('option', { name: /^(Require|Prefer)/, hidden: true })).toBeNull();

  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'only for tests' } });
  click('Save changes');
  await waitFor(() => expect(api.updateConnection).toHaveBeenCalled());
  expect(api.updateConnection.mock.calls[0]![0]).toEqual({
    id: 'c3',
    input: {
      name: 'Events',
      timeZone: 'UTC',
      kind: ConnectionKind.CLICKHOUSE,
      host: 'ch.example.com',
      port: 8123,
      database: 'default',
      username: 'glint_reader',
      password: 'only for tests',
      sslMode: SslMode.DISABLE,
      queriesAtOnce: 8,
    },
  });
});

test('a port of the server’s own stays when SSL changes', async () => {
  const { ssl, port } = await editClickHouse({ ...events, port: 9443 });
  await choose(ssl, disable);
  expect(port.value).toBe('9443');
});

test.each([
  [{ canWrite: false, seesNothing: true }, /this user can't see any tables. Grant it SELECT/],
  [{ canWrite: true, seesNothing: false }, "This user can change data. Glint won't, but a read-only user is safer."],
])('testing ClickHouse says what to know about its user', async (report, warning) => {
  api.testConnection.mockResolvedValue({ ...report, mostConnections: 0 });
  await editClickHouse();
  click('Test connection');
  expect(await screen.findByText(warning)).toBeTruthy();
});

test('adds a ClickHouse connection, which starts with its own port, database, and SSL', async () => {
  renderRoutes([{ path: '*', element: <ConnectionFormPage /> }], '/connections/new');
  const pick = (kind: string) => fireEvent.click(screen.getByRole('radio', { name: kind }));
  const details = () =>
    ['Port', 'Database', 'SSL'].map(
      (name) => screen.getByRole<HTMLInputElement>(name === 'SSL' ? 'combobox' : 'textbox', { name }).value,
    );
  const postgres = details();
  type('Host', 'db.example.com');
  type('Database', 'shop');
  pick('ClickHouse');
  expect(details()).toEqual(['8443', 'default', verify]);
  expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Host' }).value).toBe('db.example.com');
  // What someone typed for a kind is there when they come back to it.
  await choose(screen.getByRole('combobox', { name: 'SSL' }), disable);
  pick('Postgres');
  expect(details()).toEqual([postgres[0], 'shop', postgres[2]]);
  pick('BigQuery');
  pick('ClickHouse');
  expect(details()).toEqual(['8123', 'default', disable]);

  type('Name', 'Events');
  type('Username', 'glint_reader');
  click('Add connection');
  await waitFor(() => expect(api.createConnection).toHaveBeenCalled());
  expect(api.createConnection.mock.calls[0]![0]).toEqual({
    input: {
      name: 'Events',
      timeZone: 'UTC',
      kind: ConnectionKind.CLICKHOUSE,
      host: 'db.example.com',
      port: 8123,
      database: 'default',
      username: 'glint_reader',
      password: '',
      sslMode: SslMode.DISABLE,
      queriesAtOnce: 8,
    },
  });
});

function addMongo() {
  renderRoutes([{ path: '*', element: <ConnectionFormPage /> }], '/connections/new');
  fireEvent.click(screen.getByRole('radio', { name: 'MongoDB' }));
  type('Name', 'Orders');
}

const value = (label: string) => screen.getByRole<HTMLInputElement>('textbox', { name: label }).value;

test('adds a MongoDB connection from a pasted connection string, which then leaves the screen', async () => {
  addMongo();
  type('Connection string', 'mongodb+srv://glint_reader:s3cret%21@cluster0.abcd.mongodb.net/shop?retryWrites=true&w=majority');
  expect(value('Connection string')).toBe('');
  // The string's own text, with its password still encoded, is gone.
  expect(document.body.innerHTML).not.toContain('s3cret%21');
  expect(screen.getByText(/Filled in the fields below/)).toBeTruthy();
  expect(value('Address')).toBe('mongodb+srv://cluster0.abcd.mongodb.net');
  expect(value('Database')).toBe('shop');
  expect(value('Username')).toBe('glint_reader');
  expect(value('Sign-in database')).toBe('admin');
  expect(screen.getByText(/only accepts connections from the addresses on the cluster's IP access list/)).toBeTruthy();

  click('Add connection');
  await waitFor(() => expect(api.createConnection).toHaveBeenCalled());
  expect(api.createConnection.mock.calls[0]![0]).toEqual({
    input: {
      name: 'Orders',
      timeZone: 'UTC',
      kind: ConnectionKind.MONGODB,
      queriesAtOnce: 8,
      mongodb: {
        address: 'mongodb+srv://cluster0.abcd.mongodb.net',
        username: 'glint_reader',
        password: 's3cret!',
        database: 'shop',
        authDatabase: 'admin',
        tls: MongoTls.VERIFY,
        readFrom: MongoReadFrom.SECONDARY_PREFERRED,
        replicaSet: '',
      },
    },
  });
});

test('names the option in a connection string that Glint refuses, and fills in nothing', () => {
  addMongo();
  type('Connection string', 'mongodb://glint_reader:pw@db.example.com/shop?authMechanism=MONGODB-AWS');
  expect(screen.getByText('Glint signs in to MongoDB only with a username and password, not with MONGODB-AWS.')).toBeTruthy();
  expect(value('Address')).toBe('');
  type('Connection string', 'mongodb://db.example.com/?tlsCAFile=/etc/ssl/ca.pem');
  expect(screen.getByText('Glint can’t use tlsCAFile, because it names a file on Glint’s own server.')).toBeTruthy();
  click('Add connection');
  expect(api.createConnection).not.toHaveBeenCalled();
});

test('fills in a MongoDB connection by hand, and an SRV address only checks the certificate', async () => {
  addMongo();
  click('Add connection');
  expect(screen.getByText('Enter the address')).toBeTruthy();
  expect(screen.getByText('Enter the database to read')).toBeTruthy();
  expect(screen.getByText('Enter the password')).toBeTruthy();
  type('Address', 'mongodb+srv://cluster0.abcd.mongodb.net');
  type('Database', 'shop');
  type('Username', 'glint_reader');
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'pw' } });
  fireEvent.click(screen.getByRole('combobox', { name: 'TLS' }));
  fireEvent.click(screen.getByRole('option', { name: 'Off: never use TLS', hidden: true }));
  click('Add connection');
  expect(screen.getByText('A mongodb+srv:// address always checks the server’s certificate')).toBeTruthy();
  expect(api.createConnection).not.toHaveBeenCalled();
  type('Address', 'db1.example.com:27017,db2.example.com:27017');
  type('Replica set', 'rs0');
  fireEvent.click(screen.getByRole('combobox', { name: 'Read from' }));
  fireEvent.click(screen.getByRole('option', { name: 'The primary', hidden: true }));
  click('Add connection');
  await waitFor(() => expect(api.createConnection).toHaveBeenCalled());
  expect(api.createConnection.mock.calls[0]![0].input.mongodb).toMatchObject({
    address: 'db1.example.com:27017,db2.example.com:27017',
    replicaSet: 'rs0',
    tls: MongoTls.OFF,
    readFrom: MongoReadFrom.PRIMARY,
  });
});

const orders = {
  id: 'c3',
  name: 'Orders',
  kind: ConnectionKind.MONGODB,
  mongodb: {
    address: 'db.example.com:27017',
    username: 'glint_reader',
    database: 'shop',
    authDatabase: 'users',
    tls: MongoTls.REQUIRE,
    readFrom: MongoReadFrom.PRIMARY,
    replicaSet: 'rs0',
  },
  queriesAtOnce: 4,
  timeZone: 'UTC',
  syncState: SyncState.SUCCEEDED,
  syncError: '',
};

test('editing MongoDB keeps the password, until the address changes', async () => {
  api.listConnections.mockResolvedValue({ connections: [orders] });
  renderRoutes([{ path: '/connections/:connectionId', element: <ConnectionFormPage /> }], '/connections/c3');
  expect((await screen.findByRole<HTMLInputElement>('textbox', { name: 'Address' })).value).toBe('db.example.com:27017');
  expect(value('Sign-in database')).toBe('users');
  expect(screen.getByRole<HTMLInputElement>('combobox', { name: 'TLS' }).value).toBe(
    'Require: use TLS without checking the certificate',
  );
  type('Address', 'elsewhere.example.com:27017');
  click('Save changes');
  expect(screen.getByText('Enter the password again, because the address, replica set, or TLS changed')).toBeTruthy();
  type('Address', 'db.example.com:27017');
  click('Save changes');
  await waitFor(() => expect(api.updateConnection).toHaveBeenCalled());
  expect(api.updateConnection.mock.calls[0]![0].input).toMatchObject({
    queriesAtOnce: 4,
    mongodb: {
      address: 'db.example.com:27017',
      username: 'glint_reader',
      password: '',
      database: 'shop',
      authDatabase: 'users',
      tls: MongoTls.REQUIRE,
      readFrom: MongoReadFrom.PRIMARY,
      replicaSet: 'rs0',
    },
  });
});

test.each([
  [{ canWrite: true, seesNothing: false }, "This user can change data. Glint won't, but one with only the read role is safer."],
  [{ canWrite: false, seesNothing: true }, "But glint_reader can't read any collections in shop. Give it the read role on that database, or add collections to it."],
])('testing MongoDB warns of %o', async (report, warning) => {
  api.testConnection.mockResolvedValue({ ...report, mostConnections: 0 });
  addMongo();
  type('Address', 'db.example.com:27017');
  type('Database', 'shop');
  type('Username', 'glint_reader');
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'pw' } });
  click('Test connection');
  expect(await screen.findByText(warning)).toBeTruthy();
});
