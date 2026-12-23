// Starts everything the tests need: new databases, the stand-ins for
// PocketID and BigQuery, and the real Glint server with the built website. Playwright runs this.
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, openSync, readFileSync } from 'node:fs';

import { client, startPocketID } from './pocketid.ts';
import { bigQueryPort, bigQueryURL, glintPort, glintURL, mcpPort, pocketIDURL, rpcPort } from './settings.ts';

const root = new URL('../../', import.meta.url).pathname;

function psql(service: string, database: string, sql: string) {
  execFileSync(
    'docker',
    ['compose', '--profile', 'test', 'exec', '-T', service, 'psql', '-qX', '-v', 'ON_ERROR_STOP=1', '-U', 'glint', '-d', database],
    { cwd: root, input: sql, stdio: ['pipe', 'inherit', 'inherit'] },
  );
}

function newDatabase(service: string, name: string) {
  psql(service, 'postgres', `SET client_min_messages = warning;\nDROP DATABASE IF EXISTS ${name} WITH (FORCE);\nCREATE DATABASE ${name};`);
}

// First, since it fails if another run has the port. That run's databases are then left alone.
const pocketID = await startPocketID();
newDatabase('postgres-test', 'glint_e2e');
newDatabase('source-test', 'glint_e2e_source');
psql('source-test', 'glint_e2e_source', readFileSync(new URL('sample.sql', import.meta.url), 'utf8'));

// Kept out of the test results, and shown if Glint stops by itself.
const state = new URL('../.state/', import.meta.url).pathname;
mkdirSync(state, { recursive: true });
const log = openSync(`${state}glint.log`, 'w');
let stopping = false;

const bigQuery = spawn(`${root}backend/bin/bigquery-e2e`, [String(bigQueryPort)], { stdio: ['ignore', log, log] });

// Only these settings, so nothing from the developer's own Glint is used.
const glint = spawn(`${root}backend/bin/glint-e2e`, {
  stdio: ['ignore', log, log],
  env: {
    PATH: process.env.PATH,
    GLINT_DATABASE_URL: 'postgres://glint:test@localhost:5433/glint_e2e?sslmode=disable',
    GLINT_ENCRYPTION_KEY: 'only-for-tests-only-for-tests-only-for-tests',
    GLINT_BASE_URL: glintURL,
    GLINT_MCP_URL: `http://localhost:${mcpPort}`,
    GLINT_CLIENT_PORT: String(glintPort),
    GLINT_RPC_PORT: String(rpcPort),
    GLINT_MCP_PORT: String(mcpPort),
    GLINT_WEB_DIR: `${root}website/dist`,
    GLINT_POCKETID_URL: pocketIDURL,
    GLINT_POCKETID_CLIENT_ID: client.id,
    GLINT_POCKETID_CLIENT_SECRET: client.secret,
    GLINT_POCKETID_API_KEY: client.apiKey,
    GLINT_BIGQUERY_TEST_URL: bigQueryURL,
  },
});
glint.on('exit', (code) => {
  if (!stopping) {
    console.error(readFileSync(`${state}glint.log`, 'utf8'));
  }
  bigQuery.kill();
  pocketID.closeAllConnections();
  pocketID.close();
  process.exitCode = code ?? 1;
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    stopping = true;
    glint.kill('SIGTERM');
  });
}
