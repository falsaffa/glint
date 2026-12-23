/*
 * Talks to the AI app that shows this page, as MCP Apps describes: JSON-RPC
 * messages between the page and the window around it. The app's own library
 * would do this too, but it's larger than all of this, and the page has to be
 * one small file. See https://modelcontextprotocol.io/extensions/apps/overview.
 */

/** What the app says about how it shows the page. Any of it can be missing, or change later. */
export interface HostContext {
  theme?: 'light' | 'dark';
  displayMode?: string;
  availableDisplayModes?: string[];
  containerDimensions?: { height?: number; maxHeight?: number };
  safeAreaInsets?: { top: number; right: number; bottom: number; left: number };
  toolInfo?: { tool?: { name?: string } };
}

/** What a tool answered. */
export interface ToolResult {
  content?: { type: string; text?: string }[];
  isError?: boolean;
  _meta?: Record<string, unknown>;
}

export interface HostEvents {
  /** Once the app has answered, and whenever something about it changes. */
  onContext: (context: HostContext) => void;
  /** What the tool was asked. */
  onInput: (input: Record<string, unknown>) => void;
  onResult: (result: ToolResult) => void;
  onCancelled: () => void;
}

export interface Host {
  /** Asks the app to open a link, since the page can't. False if it won't. */
  openLink: (url: string) => Promise<boolean>;
  requestDisplayMode: (mode: string) => Promise<void>;
  /** Calls one of Glint's tools again, as the person. Null if the app doesn't let the page. */
  callTool: (name: string, input: Record<string, unknown>) => Promise<ToolResult | null>;
  /** Tells the app how much room the page needs, in pixels. */
  resized: (width: number, height: number) => void;
  /** Stops listening. */
  leave: () => void;
}

interface Message {
  jsonrpc: '2.0';
  id?: number | string;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { message?: string };
}

interface Welcome {
  hostCapabilities?: { openLinks?: object; serverTools?: object };
  hostContext?: HostContext;
}

export const protocolVersion = '2026-01-26';

/** Introduces the page to the app around it, and passes on what it says. */
export function joinHost(events: HostEvents): Host {
  const app = window.parent;
  const waiting = new Map<number | string, { resolve: (result: unknown) => void; reject: (error: Error) => void }>();
  let nextId = 1;
  let context: HostContext = {};
  let can: Welcome['hostCapabilities'] = {};

  // The page can't know the app's address. It sends nothing the app didn't give it.
  const send = (message: Omit<Message, 'jsonrpc'>) => app.postMessage({ jsonrpc: '2.0', ...message }, '*');
  const ask = (method: string, params: object) =>
    new Promise<unknown>((resolve, reject) => {
      const id = nextId++;
      waiting.set(id, { resolve, reject });
      send({ id, method, params });
    });

  function hear(event: MessageEvent) {
    const message = event.data as Message | null;
    // Anything else on the page's window, such as a browser extension, isn't the app.
    if (event.source !== app || typeof message !== 'object' || message?.jsonrpc !== '2.0') {
      return;
    }
    if (message.method === undefined) {
      const request = message.id !== undefined && waiting.get(message.id);
      if (request) {
        waiting.delete(message.id!);
        if (message.error) {
          request.reject(new Error(message.error.message ?? 'The app refused.'));
        } else {
          request.resolve(message.result);
        }
      }
      return;
    }
    switch (message.method) {
      case 'ui/notifications/tool-input':
        events.onInput((message.params as { arguments?: Record<string, unknown> } | undefined)?.arguments ?? {});
        break;
      case 'ui/notifications/tool-result':
        events.onResult((message.params ?? {}) as ToolResult);
        break;
      case 'ui/notifications/tool-cancelled':
        events.onCancelled();
        break;
      case 'ui/notifications/host-context-changed':
        context = { ...context, ...(message.params as HostContext) };
        events.onContext(context);
        break;
      default:
        if (message.id === undefined) {
          break;
        }
        // The page has nothing to save before it's taken away.
        if (message.method === 'ui/resource-teardown' || message.method === 'ping') {
          send({ id: message.id, result: {} });
        } else {
          app.postMessage({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } }, '*');
        }
    }
  }

  window.addEventListener('message', hear);
  ask('ui/initialize', {
    appInfo: { name: 'glint-chart', title: 'Glint chart', version: '1' },
    appCapabilities: { availableDisplayModes: ['inline', 'fullscreen'] },
    protocolVersion,
  }).then(
    (result) => {
      const { hostCapabilities, hostContext } = (result ?? {}) as Welcome;
      can = hostCapabilities ?? {};
      context = { ...hostContext, ...context };
      events.onContext(context);
      send({ method: 'ui/notifications/initialized', params: {} });
    },
    // It may still send the result.
    () => {},
  );

  return {
    openLink: async (url) => {
      if (!can?.openLinks) {
        return false;
      }
      try {
        const result = (await ask('ui/open-link', { url })) as { isError?: boolean } | undefined;
        return !result?.isError;
      } catch {
        return false;
      }
    },
    requestDisplayMode: async (mode) => {
      try {
        const result = (await ask('ui/request-display-mode', { mode })) as { mode?: string } | undefined;
        if (result?.mode) {
          context = { ...context, displayMode: result.mode };
          events.onContext(context);
        }
      } catch {
        // It stays as it is.
      }
    },
    callTool: async (name, input) =>
      can?.serverTools ? ((await ask('tools/call', { name, arguments: input })) as ToolResult) : null,
    resized: (width, height) => send({ method: 'ui/notifications/size-changed', params: { width, height } }),
    leave: () => window.removeEventListener('message', hear),
  };
}
