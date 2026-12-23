// Beside the ports `make dev` uses, so both can run at once.
export const glintPort = 1238;
export const rpcPort = 1239;
export const mcpPort = 1240;
export const pocketIDPort = 1241;

export const glintURL = `http://localhost:${glintPort}`;
export const pocketIDURL = `http://localhost:${pocketIDPort}`;

/** The stand-in for a customer's database, as Glint connects to it. */
export const sampleDatabase = { host: 'localhost', port: 5434, database: 'glint_e2e_source', username: 'glint', password: 'test' };

/** The first person to sign in, whom Glint makes an admin. */
export const admin = { email: 'ada@example.com', name: 'Ada Admin' };
/** People she invites. */
export const editor = { email: 'ben@example.com', name: 'Ben Editor' };
export const viewer = { email: 'vera@example.com', name: 'Vera Viewer' };

/** Where the sessions and the sample connection are kept during a run. */
export const adminSession = new URL('../.state/admin.json', import.meta.url).pathname;
export const editorSession = new URL('../.state/editor.json', import.meta.url).pathname;
export const viewerSession = new URL('../.state/viewer.json', import.meta.url).pathname;
export const sampleConnection = new URL('../.state/connection.json', import.meta.url).pathname;
