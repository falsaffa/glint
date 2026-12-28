// Starts everything the tests need: new databases, the stand-ins for the
// identity provider and BigQuery, and the real Glint server with the built
// website. Playwright runs this.
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, openSync, readFileSync } from 'node:fs';

import { startProvider } from './provider.ts';
import { bigQueryPort, glintBinary, glintEnvironment, imageBucket, sampleMongo } from './settings.ts';

const root = new URL('../../', import.meta.url).pathname;

function psql(service: string, database: string, sql: string) {
  execFileSync(
    'docker',
    ['compose', '--profile', 'test', 'exec', '-T', service, 'psql', '-qX', '-v', 'ON_ERROR_STOP=1', '-U', 'glint', '-d', database],
    { cwd: root, input: sql, stdio: ['pipe', 'inherit', 'inherit'] },
  );
}

function newClickHouse() {
  execFileSync(
    'docker',
    ['compose', '--profile', 'test', 'exec', '-T', 'clickhouse-24-8', 'clickhouse-client', '--user=glint', '--password=test', '--multiquery'],
    { cwd: root, input: readFileSync(new URL('clickhouse.sql', import.meta.url)), stdio: ['pipe', 'inherit', 'inherit'] },
  );
}

/** Makes the sample MongoDB database again, with a user that can only read it. */
function newMongo() {
  const { database, username, password } = sampleMongo;
  const script = `
const shop = db.getSiblingDB(${JSON.stringify(database)});
shop.dropDatabase();
if (db.getSiblingDB('admin').getUser(${JSON.stringify(username)})) {
  db.getSiblingDB('admin').dropUser(${JSON.stringify(username)});
}
db.getSiblingDB('admin').createUser({ user: ${JSON.stringify(username)}, pwd: ${JSON.stringify(password)}, roles: [{ role: 'read', db: ${JSON.stringify(database)} }] });
// Two in five orders have a coupon, so the schema says how often it's seen.
shop.orders.insertMany(Array.from({ length: 50 }, (_, i) => ({
  number: i + 1,
  status: ['paid', 'shipped', 'refunded'][i % 3],
  total: NumberDecimal(String(10 + i)),
  placed_at: new Date(Date.UTC(2026, i % 12, 1 + (i % 28))),
  customer: { name: 'Customer ' + (i % 7), city: ['Lisbon', 'Osaka', 'Lagos'][i % 3] },
  items: [{ sku: 'A' + (i % 5), quantity: 1 + (i % 3) }],
  ...(i % 5 < 2 ? { coupon: 'SAVE' + (i % 4) } : {}),
})));
shop.customers.insertMany(Array.from({ length: 7 }, (_, i) => ({ name: 'Customer ' + i, since: new Date(Date.UTC(2025, i, 1)) })));
`;
  execFileSync(
    'docker',
    ['compose', '--profile', 'test', 'exec', '-T', sampleMongo.service, 'mongosh', '--port', String(sampleMongo.port), '-u', 'glint', '-p', 'test', '--quiet'],
    { cwd: root, input: script, stdio: ['pipe', 'ignore', 'inherit'] },
  );
}

/** Empties the tests' image bucket, which the last run's images, from a database that's gone now, were left in. */
function emptyImageBucket() {
  execFileSync('docker', ['compose', '--profile', 'test', 'exec', '-T', 'images-test', 'weed', 'shell'], {
    cwd: root,
    input: `fs.rm -rf /buckets/${imageBucket.name}/images /buckets/${imageBucket.name}/checks\n`,
    stdio: ['pipe', 'ignore', 'inherit'],
  });
}

function newDatabase(service: string, name: string) {
  // Not DROP DATABASE … WITH (FORCE), which the source, on an old Postgres, doesn't have.
  psql(
    service,
    'postgres',
    `SET client_min_messages = warning;
SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${name}' AND pid <> pg_backend_pid();
DROP DATABASE IF EXISTS ${name};
CREATE DATABASE ${name};`,
  );
}

// First, since it fails if another run has the port. That run's databases are then left alone.
const provider = await startProvider();
newDatabase('postgres-test', 'glint_e2e');
emptyImageBucket();
newDatabase('source-oldest', 'glint_e2e_source');
// `make answers` has a made-up company of its own.
const sample = new URL(process.env.E2E_SAMPLE ?? 'sample.sql', import.meta.url);
psql('source-oldest', 'glint_e2e_source', readFileSync(sample, 'utf8'));
newDatabase('source-oldest', 'glint_e2e_relations');
psql('source-oldest', 'glint_e2e_relations', readFileSync(new URL('relations.sql', import.meta.url), 'utf8'));
newDatabase('source-oldest', 'glint_e2e_many');
psql('source-oldest', 'glint_e2e_many', readFileSync(new URL('many.sql', import.meta.url), 'utf8'));
newClickHouse();
newMongo();

// Kept out of the test results, and shown if Glint stops by itself.
const state = new URL('../.state/', import.meta.url).pathname;
mkdirSync(state, { recursive: true });
const log = openSync(`${state}glint.log`, 'w');
let stopping = false;

const bigQuery = spawn(`${root}backend/bin/bigquery-e2e`, [String(bigQueryPort)], { stdio: ['ignore', log, log] });

const glint = spawn(glintBinary, { stdio: ['ignore', log, log], env: glintEnvironment() });
glint.on('exit', (code) => {
  if (!stopping) {
    console.error(readFileSync(`${state}glint.log`, 'utf8'));
  }
  bigQuery.kill();
  provider.closeAllConnections();
  provider.close();
  process.exitCode = code ?? 1;
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    stopping = true;
    glint.kill('SIGTERM');
  });
}
