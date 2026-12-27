import { Code, ConnectError, createClient, type Interceptor } from '@connectrpc/connect';
import { createConnectTransport } from '@connectrpc/connect-web';

import { warnOfDeprecatedFields } from './deprecated';
import { AccountService } from '../gen/glint/v1/account_pb';
import { AppService } from '../gen/glint/v1/app_pb';
import { AuditService } from '../gen/glint/v1/audit_pb';
import { BookmarkService } from '../gen/glint/v1/bookmark_pb';
import { ChartService } from '../gen/glint/v1/chart_pb';
import { ConnectionService } from '../gen/glint/v1/connection_pb';
import { ContentService } from '../gen/glint/v1/content_pb';
import { ContextService } from '../gen/glint/v1/context_pb';
import { DashboardService } from '../gen/glint/v1/dashboard_pb';
import { DocumentService } from '../gen/glint/v1/document_pb';
import { EmailService } from '../gen/glint/v1/email_pb';
import { FilterService } from '../gen/glint/v1/filter_pb';
import { FolderService } from '../gen/glint/v1/folder_pb';
import { IdentityProviderService } from '../gen/glint/v1/identity_provider_pb';
import { NotificationService } from '../gen/glint/v1/notification_pb';
import { QueryService } from '../gen/glint/v1/query_pb';
import { SchemaService } from '../gen/glint/v1/schema_pb';
import { SearchService } from '../gen/glint/v1/search_pb';
import { SessionService } from '../gen/glint/v1/session_pb';
import { SettingsService } from '../gen/glint/v1/settings_pb';
import { StatusService } from '../gen/glint/v1/status_pb';
import { SuggestionService } from '../gen/glint/v1/suggestion_pb';

let onSessionEnded = () => {};

/** Sets what to do when the server says the session is missing or expired. */
export function setSessionEndedHandler(handler: () => void) {
  onSessionEnded = handler;
}

const watchSession: Interceptor = (next) => async (req) => {
  try {
    return await next(req);
  } catch (error) {
    if (ConnectError.from(error).code === Code.Unauthenticated) {
      onSessionEnded();
    }
    throw error;
  }
};

const transport = createConnectTransport({
  baseUrl: window.location.origin,
  interceptors: [watchSession, warnOfDeprecatedFields],
});

export const accountClient = createClient(AccountService, transport);
export const appClient = createClient(AppService, transport);
export const auditClient = createClient(AuditService, transport);
export const bookmarkClient = createClient(BookmarkService, transport);
export const chartClient = createClient(ChartService, transport);
export const connectionClient = createClient(ConnectionService, transport);
export const contentClient = createClient(ContentService, transport);
export const contextClient = createClient(ContextService, transport);
export const dashboardClient = createClient(DashboardService, transport);
export const documentClient = createClient(DocumentService, transport);
export const emailClient = createClient(EmailService, transport);
export const filterClient = createClient(FilterService, transport);
export const folderClient = createClient(FolderService, transport);
export const identityProviderClient = createClient(IdentityProviderService, transport);
export const notificationClient = createClient(NotificationService, transport);
export const queryClient = createClient(QueryService, transport);
export const schemaClient = createClient(SchemaService, transport);
export const searchClient = createClient(SearchService, transport);
export const sessionClient = createClient(SessionService, transport);
export const settingsClient = createClient(SettingsService, transport);
export const statusClient = createClient(StatusService, transport);
export const suggestionClient = createClient(SuggestionService, transport);
