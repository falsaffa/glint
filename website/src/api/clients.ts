import { createClient } from '@connectrpc/connect';
import { createConnectTransport } from '@connectrpc/connect-web';

import { StatusService } from '../gen/glint/v1/status_pb';

const transport = createConnectTransport({ baseUrl: window.location.origin });

export const statusClient = createClient(StatusService, transport);
