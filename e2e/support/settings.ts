// Beside the ports `make dev` uses, so both can run at once.
export const glintPort = 1238;
export const rpcPort = 1239;
export const mcpPort = 1240;
export const pocketIDPort = 1241;

export const glintURL = `http://localhost:${glintPort}`;
export const pocketIDURL = `http://localhost:${pocketIDPort}`;

/** The first person to sign in, whom Glint makes an admin. */
export const admin = { email: 'ada@example.com', name: 'Ada Admin' };
/** Someone she invites. */
export const editor = { email: 'ben@example.com', name: 'Ben Editor' };

/** Where the sessions and the sample connection are kept during a run. */
export const adminSession = new URL('../.state/admin.json', import.meta.url).pathname;
export const editorSession = new URL('../.state/editor.json', import.meta.url).pathname;
export const sampleConnection = new URL('../.state/connection.json', import.meta.url).pathname;
