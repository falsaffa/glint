import { createHash, randomBytes } from 'node:crypto';

import type { APIRequestContext, FrameLocator, Page } from '@playwright/test';

import { call } from './api.ts';
import { glintURL } from './settings.ts';

/**
 * What an AI app lets a page that asks for nothing do, from the MCP Apps
 * specification. It allows neither WebAssembly nor any request.
 */
const sandboxPolicy =
  "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' data:; connect-src 'none'";

export interface ToolResult {
  isError?: boolean;
  content: { type: string; text: string }[];
  _meta?: Record<string, unknown>;
}

interface Tool {
  name: string;
  _meta?: { ui?: { resourceUri?: string } };
}

/**
 * An AI app connected to Glint as whoever is signed in with request, and what it does over MCP. It may
 * only read, unless it's also allowed to change things, to remember, or for an admin's, to review context.
 * Given a name, it says it's called that when it starts, as an app does; otherwise Glint knows it only
 * as an app on this computer.
 */
export async function connectAIApp(
  request: APIRequestContext,
  {
    remember = false,
    change = false,
    review = false,
    name = '',
  }: { remember?: boolean; change?: boolean; review?: boolean; name?: string } = {},
) {
  const redirectUri = 'http://localhost:4199/callback';
  const verifier = randomBytes(32).toString('base64url');
  const { redirectUrl } = await call<{ redirectUrl: string }>(request, 'AppService/Authorize', {
    request: {
      responseType: 'code',
      clientId: 'glint-mcp',
      redirectUri,
      scope: ['read', change && 'change', remember && 'remember', review && 'review'].filter(Boolean).join(' '),
      state: 'the-state',
      codeChallenge: createHash('sha256').update(verifier).digest('base64url'),
      codeChallengeMethod: 'S256',
    },
    allow: true,
    change,
    remember,
    review,
  });
  const code = new URL(redirectUrl).searchParams.get('code')!;
  const tokens = await request.post(`${glintURL}/apps/token`, {
    form: { grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: 'glint-mcp', code_verifier: verifier },
  });
  const { access_token: token } = (await tokens.json()) as { access_token: string };

  let id = 0;
  async function ask<T>(method: string, params: object = {}): Promise<T> {
    const response = await request.post(`${glintURL}/mcp`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json, text/event-stream' },
      data: { jsonrpc: '2.0', id: ++id, method, params },
    });
    const { result, error } = (await response.json()) as { result?: T; error?: { message: string } };
    if (!result) {
      throw new Error(`${method} failed with ${response.status()}: ${error?.message}`);
    }
    return result;
  }
  if (name) {
    await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name, version: '1' } });
  }
  return {
    token,
    callTool: (name: string, args: object) => ask<ToolResult>('tools/call', { name, arguments: args }),
    /** The page that a tool's results are shown with. */
    viewOf: async (name: string) => {
      const { tools } = await ask<{ tools: Tool[] }>('tools/list');
      const uri = tools.find((tool) => tool.name === name)?._meta?.ui?.resourceUri;
      if (!uri) {
        throw new Error(`${name} has no view`);
      }
      const { contents } = await ask<{ contents: { mimeType: string; text: string }[] }>('resources/read', { uri });
      return contents[0]!;
    },
  };
}

/**
 * Shows a tool's result in a conversation, as an AI app does: its view, in a
 * sandbox that loads nothing, with messages to and from the page around it.
 */
export async function showInConversation(
  page: Page,
  html: string,
  result: ToolResult,
  theme: 'light' | 'dark' = 'light',
): Promise<{ view: FrameLocator; openedLinks: () => Promise<string[]> }> {
  await page.setContent(
    `<!doctype html><meta name="color-scheme" content="light dark"><style>:root { color-scheme: ${theme} } iframe { width: 720px; border: 0 }</style><h1>A conversation</h1>`,
  );
  const guarded = html.replace('<head>', `<head><meta http-equiv="Content-Security-Policy" content="${sandboxPolicy}">`);
  await page.evaluate(
    ({ guarded, result, theme }) => {
      const opened: string[] = [];
      Object.assign(window, { opened });
      const frame = document.createElement('iframe');
      frame.sandbox.add('allow-scripts');
      frame.title = 'Glint chart';
      window.addEventListener('message', ({ source, data }) => {
        if (source !== frame.contentWindow) {
          return;
        }
        const send = (message: object) => frame.contentWindow!.postMessage({ jsonrpc: '2.0', ...message }, '*');
        switch (data.method) {
          case 'ui/initialize':
            send({
              id: data.id,
              result: {
                protocolVersion: data.params.protocolVersion,
                hostInfo: { name: 'e2e', version: '1' },
                hostCapabilities: { openLinks: {} },
                hostContext: { theme, displayMode: 'inline', availableDisplayModes: ['inline'] },
              },
            });
            break;
          case 'ui/notifications/initialized':
            send({ method: 'ui/notifications/tool-input', params: { arguments: {} } });
            send({ method: 'ui/notifications/tool-result', params: result });
            break;
          case 'ui/notifications/size-changed':
            frame.style.height = `${data.params.height}px`;
            break;
          case 'ui/open-link':
            opened.push(data.params.url);
            send({ id: data.id, result: {} });
            break;
        }
      });
      frame.srcdoc = guarded;
      document.body.append(frame);
    },
    { guarded, result, theme },
  );
  return {
    view: page.frameLocator('iframe[title="Glint chart"]'),
    openedLinks: () => page.evaluate(() => (window as unknown as { opened: string[] }).opened),
  };
}
