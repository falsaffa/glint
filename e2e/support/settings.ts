// Beside the ports `make dev` uses, so both can run at once.
export const glintPort = 1238;
export const rpcPort = 1239;
export const mcpPort = 1240;
export const providerPort = 1241;
export const bigQueryPort = 1242;

export const glintURL = `http://localhost:${glintPort}`;
export const providerURL = `http://localhost:${providerPort}`;
/** For a test that needs a Glint with other settings, beside the one that all the others use. */
export const otherGlintPorts = { client: 1246, rpc: 1247, mcp: 1248 };

/** The stand-in for Google. Its service account's key is at /key. */
export const bigQueryURL = `http://localhost:${bigQueryPort}`;

/** The identity provider the admin adds in Settings › Sign-in, which is the stand-in. */
export const identityProvider = { id: 'acme-sso', name: 'Acme SSO', issuer: providerURL };

/** The stand-in for a customer's database, as Glint connects to it. */
export const sampleDatabase = { host: 'localhost', port: 5435, database: 'glint_e2e_source', username: 'glint', password: 'test' };

/** Another one, whose tables refer to each other. */
export const relatedDatabase = { ...sampleDatabase, database: 'glint_e2e_relations' };

/** One with more tables than the schema's diagram draws at once. */
export const largeDatabase = { ...sampleDatabase, database: 'glint_e2e_many' };

/** A sample MongoDB database, on the newest server from compose.yaml, with a user that can only read it. */
export const sampleMongo = {
  service: 'mongodb-9-0',
  port: 27190,
  database: 'glint_e2e_shop',
  username: 'glint_e2e_reader',
  password: 'only-for-tests',
  /** As an admin would paste it. The server is a replica set of one, without TLS. */
  get connectionString() {
    return `mongodb://${this.username}:${this.password}@127.0.0.1:${this.port}/${this.database}?replicaSet=rs0&tls=false&retryWrites=true`;
  },
};

/** Whose key it gives out, and the project that's from. */
export const bigQuery = { project: 'glint-test-shop', account: 'glint@glint-test-shop.iam.gserviceaccount.com' };

/** The oldest ClickHouse that Glint supports, from compose.yaml, with what's in clickhouse.sql. */
export const clickHouse = { host: 'localhost', port: 1244, database: 'glint_e2e', username: 'glint_e2e_reader', password: 'test' };

/** The test image server, from compose.yaml, and the bucket the tests' Glint keeps images in. */
export const imageBucket = {
  endpoint: 'http://localhost:1243',
  name: 'glint-e2e',
  region: 'us-east-1',
  keyId: 'glint-test',
  secret: 'only-for-tests',
};

/** The person who sets up Glint with its setup link, and so its first admin. */
export const admin = { email: 'ada@example.com', name: 'Ada Admin' };
/** People she invites. */
export const editor = { email: 'ben@example.com', name: 'Ben Editor' };
export const viewer = { email: 'vera@example.com', name: 'Vera Viewer' };

/** Where the sessions and the sample connection are kept during a run. */
export const adminSession = new URL('../.state/admin.json', import.meta.url).pathname;
export const editorSession = new URL('../.state/editor.json', import.meta.url).pathname;
export const viewerSession = new URL('../.state/viewer.json', import.meta.url).pathname;
export const sampleConnection = new URL('../.state/connection.json', import.meta.url).pathname;

/** The Glint the tests run, built by `make e2e`. */
export const glintBinary = new URL('../../backend/bin/glint-e2e', import.meta.url).pathname;

/** Glint's settings: only these, so nothing from the developer's own Glint is used. */
export function glintEnvironment() {
  return {
    PATH: process.env.PATH,
    GLINT_DATABASE_URL: 'postgres://glint:test@localhost:5433/glint_e2e?sslmode=disable',
    GLINT_ENCRYPTION_KEY: 'only-for-tests-only-for-tests-only-for-tests',
    GLINT_BASE_URL: glintURL,
    GLINT_MCP_URL: `http://localhost:${mcpPort}`,
    GLINT_CLIENT_PORT: String(glintPort),
    GLINT_RPC_PORT: String(rpcPort),
    GLINT_MCP_PORT: String(mcpPort),
    GLINT_WEB_DIR: new URL('../../website/dist', import.meta.url).pathname,
    GLINT_BIGQUERY_TEST_URL: bigQueryURL,
    GLINT_IMAGE_BUCKET_ENDPOINT: imageBucket.endpoint,
    GLINT_IMAGE_BUCKET: imageBucket.name,
    GLINT_IMAGE_BUCKET_REGION: imageBucket.region,
    GLINT_IMAGE_BUCKET_KEY_ID: imageBucket.keyId,
    GLINT_IMAGE_BUCKET_SECRET: imageBucket.secret,
  };
}
