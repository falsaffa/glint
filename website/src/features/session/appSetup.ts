import type { GetAppSetupResponse } from '../../gen/glint/v1/app_pb';

/** What an AI app may do besides reading. Glint asks the person to agree to each. */
export interface Access {
  change: boolean;
  remember: boolean;
  /** Only for admins. */
  review: boolean;
}

type Setup = Pick<GetAppSetupResponse, 'mcpUrl' | 'clientId'>;

export const permissions = ({ change, remember, review }: Access) => [
  'read',
  ...(change ? ['change'] : []),
  ...(remember ? ['remember'] : []),
  ...(review ? ['review'] : []),
];

export function claudeCodeCommands({ mcpUrl, clientId }: Setup, access: Access) {
  const config = {
    type: 'http',
    url: mcpUrl,
    oauth: { clientId, scopes: permissions(access).join(' ') },
  };
  return `claude mcp add-json glint '${JSON.stringify(config)}'\nclaude mcp login glint`;
}

export function cursorConfig({ mcpUrl, clientId }: Setup, access: Access) {
  const glint = {
    url: mcpUrl,
    auth: { CLIENT_ID: clientId, scopes: permissions(access) },
  };
  return JSON.stringify({ mcpServers: { glint } }, null, 2);
}

/** Whether apps in the cloud could reach the address: they need HTTPS, and not this computer. */
export function reachableFromCloud(mcpUrl: string) {
  const { protocol, hostname } = new URL(mcpUrl);
  return protocol === 'https:' && !/^(localhost|127\..*|\[::1\])$/.test(hostname);
}
