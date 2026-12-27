package auditlog

import (
	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/audit"
)

// recorded is what an API method does about the audit log: the entries it can
// add, or why it adds none.
type recorded struct {
	adds []audit.Action
	not  string
}

func adds(actions ...audit.Action) recorded { return recorded{adds: actions} }

func not(because string) recorded { return recorded{not: because} }

// methods has every API method. A test fails for one that isn't here, so that
// nothing people can do is forgotten.
var methods = map[string]recorded{
	"AccountService.ListWaysIn":     not("it only lists the person's own ways in"),
	"AccountService.RenamePasskey":  not("it affects only the person who does it"),
	"AccountService.RemovePasskey":  adds(glintv1.AuditAction_AUDIT_ACTION_PASSKEY_REMOVED),
	"AccountService.UnlinkIdentity": adds(glintv1.AuditAction_AUDIT_ACTION_IDENTITY_UNLINKED),

	"AppService.GetAppSetup":           not("it's the same for everyone"),
	"AppService.DescribeAuthorization": not("nothing is approved yet"),
	"AppService.Authorize":             adds(glintv1.AuditAction_AUDIT_ACTION_APP_CONNECTED),
	"AppService.ListConnectedApps":     not("it only lists the person's own apps"),
	"AppService.DisconnectApp":         adds(glintv1.AuditAction_AUDIT_ACTION_APP_DISCONNECTED),

	"AuditService.ListAuditEvents":     not("reading the log would fill it"),
	"AuditService.GetAuditEvent":       not("reading the log would fill it"),
	"AuditService.GetAuditSettings":    not("it only reads settings, for admins"),
	"AuditService.UpdateAuditSettings": adds(glintv1.AuditAction_AUDIT_ACTION_AUDIT_TURNED_ON, glintv1.AuditAction_AUDIT_ACTION_AUDIT_TURNED_OFF, glintv1.AuditAction_AUDIT_ACTION_AUDIT_CHANGED),
	"AuditService.CountOldAuditEvents": not("it only reads settings, for admins"),

	"BookmarkService.ListBookmarks":    not("it affects only the person who does it"),
	"BookmarkService.AddBookmark":      not("it affects only the person who does it"),
	"BookmarkService.RemoveBookmark":   not("it affects only the person who does it"),
	"BookmarkService.ReorderBookmarks": not("it affects only the person who does it"),

	"ChartService.GetChart":              adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_OPENED),
	"ChartService.ListCharts":            adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_OPENED),
	"ChartService.CreateChart":           adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_CREATED),
	"ChartService.UpdateChart":           adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_CHANGED, glintv1.AuditAction_AUDIT_ACTION_CONTENT_RENAMED),
	"ChartService.RenameChart":           adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_RENAMED),
	"ChartService.MoveChart":             adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_MOVED),
	"ChartService.DeleteChart":           adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_DELETED),
	"ChartService.GetChartGrants":        not("it only lists who can open a chart"),
	"ChartService.SetChartGrants":        adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_SHARED),
	"ChartService.CountCharts":           not("it only counts"),
	"ChartService.RunChart":              adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_OPENED, glintv1.AuditAction_AUDIT_ACTION_QUERY_RUN),
	"ChartService.AnalyzeChart":          adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_OPENED, glintv1.AuditAction_AUDIT_ACTION_QUERY_RUN),
	"ChartService.ShowChart":             adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_OPENED, glintv1.AuditAction_AUDIT_ACTION_QUERY_RUN),
	"ChartService.ShowNewChart":          adds(glintv1.AuditAction_AUDIT_ACTION_QUERY_RUN),
	"ChartService.GetShownChart":         not("the person was shown it already, and it runs nothing"),
	"ChartService.ListChartFilterValues": adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_OPENED, glintv1.AuditAction_AUDIT_ACTION_VALUES_LISTED),
	"ChartService.GetChartColors":        not("it's the same for everyone"),

	"ConnectionService.TestConnection":      not("it saves nothing, and reads no data"),
	"ConnectionService.CreateConnection":    adds(glintv1.AuditAction_AUDIT_ACTION_CONNECTION_CREATED),
	"ConnectionService.GetConnection":       not("it only reads settings, for admins"),
	"ConnectionService.ListConnections":     not("it only lists names"),
	"ConnectionService.UpdateConnection":    adds(glintv1.AuditAction_AUDIT_ACTION_CONNECTION_CHANGED),
	"ConnectionService.DeleteConnection":    adds(glintv1.AuditAction_AUDIT_ACTION_CONNECTION_DELETED),
	"ConnectionService.GetConnectionGrants": not("it only reads settings, for admins"),
	"ConnectionService.SetConnectionGrants": adds(glintv1.AuditAction_AUDIT_ACTION_CONNECTION_SHARED),

	"ContentService.ListContentFolders": not("it only lists names"),
	"ContentService.ListContentItems":   adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_OPENED),
	"ContentService.GetContentGrants":   not("it only reads settings, for admins"),
	"ContentService.SetContentGrants":   adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_SHARED),

	"ContextService.FindContext":          not("it finds words, as searching does"),
	"ContextService.GetContext":           not("it reads definitions, which are for everyone, and no data"),
	"ContextService.GetContextAttachment": not("it reads an entry's example, and no data"),
	"ContextService.ListContext":          not("it only lists definitions, which are for everyone"),
	"ContextService.CreateContext":        adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_OPENED, glintv1.AuditAction_AUDIT_ACTION_CONTENT_CREATED, glintv1.AuditAction_AUDIT_ACTION_QUERY_RUN),
	"ContextService.UpdateContext":        adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_OPENED, glintv1.AuditAction_AUDIT_ACTION_CONTENT_CHANGED, glintv1.AuditAction_AUDIT_ACTION_CONTENT_RENAMED, glintv1.AuditAction_AUDIT_ACTION_QUERY_RUN),
	"ContextService.ArchiveContext":       adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_ARCHIVED),
	"ContextService.RestoreContext":       adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_RESTORED),
	"ContextService.DeleteContext":        adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_DELETED),
	"ContextService.SaveContext":          adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_OPENED, glintv1.AuditAction_AUDIT_ACTION_QUERY_RUN),
	"ContextService.ForgetContext":        not("it affects only the person who does it"),
	"ContextService.ListContextVersions":  not("it reads definitions, which are for everyone, and no data"),
	"ContextService.ListMissingContext":   not("it only lists words"),
	"ContextService.DismissMissingWord":   not("it only takes a word off a list of things to do"),
	"ContextService.CountSegment":         adds(glintv1.AuditAction_AUDIT_ACTION_QUERY_RUN),

	"DashboardService.GetDashboard":              adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_OPENED),
	"DashboardService.CreateDashboard":           adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_CREATED),
	"DashboardService.UpdateDashboard":           adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_CHANGED, glintv1.AuditAction_AUDIT_ACTION_CONTENT_RENAMED),
	"DashboardService.UpdateDashboardChart":      adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_CHANGED),
	"DashboardService.UpdateDashboardSettings":   adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_CHANGED),
	"DashboardService.RenameDashboard":           adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_RENAMED),
	"DashboardService.MoveDashboard":             adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_MOVED),
	"DashboardService.GetDashboardGrants":        not("it only lists who can open a dashboard"),
	"DashboardService.SetDashboardGrants":        adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_SHARED),
	"DashboardService.DeleteDashboard":           adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_DELETED),
	"DashboardService.RunDashboardChart":         adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_OPENED, glintv1.AuditAction_AUDIT_ACTION_QUERY_RUN),
	"DashboardService.ShowDashboardChart":        adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_OPENED, glintv1.AuditAction_AUDIT_ACTION_QUERY_RUN),
	"DashboardService.ListDashboardFilterValues": adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_OPENED, glintv1.AuditAction_AUDIT_ACTION_VALUES_LISTED),

	"FilterService.FindFilters":      not("it reads SQL without running it"),
	"FilterService.ListFilterValues": adds(glintv1.AuditAction_AUDIT_ACTION_VALUES_LISTED),

	"DocumentService.GetDocument":         adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_OPENED),
	"DocumentService.CreateDocument":      adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_CREATED),
	"DocumentService.UpdateDocument":      adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_CHANGED, glintv1.AuditAction_AUDIT_ACTION_CONTENT_RENAMED),
	"DocumentService.RenameDocument":      adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_RENAMED),
	"DocumentService.MoveDocument":        adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_MOVED),
	"DocumentService.GetDocumentGrants":   not("it only lists who can open a document"),
	"DocumentService.SetDocumentGrants":   adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_SHARED),
	"DocumentService.DeleteDocument":      adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_DELETED),
	"DocumentService.RunDocumentChart":    adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_OPENED, glintv1.AuditAction_AUDIT_ACTION_QUERY_RUN),
	"DocumentService.ShowDocumentChart":   adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_OPENED, glintv1.AuditAction_AUDIT_ACTION_QUERY_RUN),
	"DocumentService.StartDocumentImage":  not("an upload changes nothing until the document is saved with it, which UpdateDocument records"),
	"DocumentService.FinishDocumentImage": not("an upload changes nothing until the document is saved with it, which UpdateDocument records"),
	"DocumentService.UploadDocumentImage": not("an upload changes nothing until the document is saved with it, which UpdateDocument records"),

	"FolderService.ListFolders":      not("it only lists names"),
	"FolderService.CreateFolder":     adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_CREATED),
	"FolderService.RenameFolder":     adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_RENAMED),
	"FolderService.MoveFolder":       adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_MOVED),
	"FolderService.DeleteFolder":     adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_DELETED),
	"FolderService.GetFolderGrants":  not("it only lists who can open a folder"),
	"FolderService.SetFolderGrants":  adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_SHARED),
	"FolderService.PreviewMove":      not("it moves nothing"),
	"FolderService.ListShared":       not("it only lists names"),
	"FolderService.SearchPrincipals": not("it only lists names"),

	"EmailService.GetEmailSettings":    not("it only reads settings, for admins"),
	"EmailService.UpdateEmailSettings": adds(glintv1.AuditAction_AUDIT_ACTION_SETTINGS_CHANGED),
	"EmailService.SendTestEmail":       not("it changes nothing, and goes to whoever asks"),
	"EmailService.DeleteEmailSettings": adds(glintv1.AuditAction_AUDIT_ACTION_SETTINGS_CHANGED),

	"IdentityProviderService.ListIdentityProviders":  not("it only reads settings, for admins"),
	"IdentityProviderService.CreateIdentityProvider": adds(glintv1.AuditAction_AUDIT_ACTION_PROVIDER_CREATED),
	"IdentityProviderService.UpdateIdentityProvider": adds(glintv1.AuditAction_AUDIT_ACTION_PROVIDER_CHANGED),
	"IdentityProviderService.DeleteIdentityProvider": adds(glintv1.AuditAction_AUDIT_ACTION_PROVIDER_DELETED),
	"IdentityProviderService.SetUpScim":              adds(glintv1.AuditAction_AUDIT_ACTION_SCIM_TOKEN_CREATED),
	"IdentityProviderService.UpdateScim":             adds(glintv1.AuditAction_AUDIT_ACTION_SCIM_CHANGED),
	"IdentityProviderService.TurnOffScim":            adds(glintv1.AuditAction_AUDIT_ACTION_SCIM_TURNED_OFF),

	"MetricService.ShowMetric": adds(glintv1.AuditAction_AUDIT_ACTION_QUERY_RUN),
	"MetricService.RunMetric":  adds(glintv1.AuditAction_AUDIT_ACTION_QUERY_RUN),

	"NotificationService.ListNotifications":        not("it affects only the person who does it"),
	"NotificationService.CountUnreadNotifications": not("it affects only the person who does it"),
	"NotificationService.MarkNotificationsRead":    not("it affects only the person who does it"),
	"NotificationService.MarkAllNotificationsRead": not("it affects only the person who does it"),

	"QueryService.RunQuery":  adds(glintv1.AuditAction_AUDIT_ACTION_QUERY_RUN),
	"QueryService.ReadSteps": not("it reads a query without running it"),

	"SchemaService.GetSchema":  not("it reads the names of tables and columns, which Glint keeps, and no data"),
	"SchemaService.SyncSchema": adds(glintv1.AuditAction_AUDIT_ACTION_CONNECTION_SYNCED),

	"SearchService.Search":             not("it finds names, and opening what it finds is recorded"),
	"SearchService.ListCreators":       not("it only lists names"),
	"SearchService.ListTags":           not("it only lists words, as searching finds them"),
	"SearchService.ListRecentlyOpened": not("it affects only the person who does it"),
	"SearchService.RecordOpened":       not("opening is recorded when the content is sent"),

	"SessionService.GetCurrentUser": not("it only says who's signed in"),
	"SessionService.SignOut":        adds(glintv1.AuditAction_AUDIT_ACTION_SIGNED_OUT),

	"SuggestionService.SuggestContext":     adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_OPENED, glintv1.AuditAction_AUDIT_ACTION_CONTEXT_SUGGESTED, glintv1.AuditAction_AUDIT_ACTION_QUERY_RUN),
	"SuggestionService.ListSuggestions":    not("it only lists suggestions"),
	"SuggestionService.GetSuggestion":      not("it only reads a suggestion"),
	"SuggestionService.ListAffectedCharts": not("it only lists names"),
	"SuggestionService.ApproveSuggestion":  adds(glintv1.AuditAction_AUDIT_ACTION_CONTENT_OPENED, glintv1.AuditAction_AUDIT_ACTION_CONTENT_CREATED, glintv1.AuditAction_AUDIT_ACTION_CONTENT_CHANGED, glintv1.AuditAction_AUDIT_ACTION_CONTENT_RENAMED, glintv1.AuditAction_AUDIT_ACTION_CONTENT_ARCHIVED, glintv1.AuditAction_AUDIT_ACTION_QUERY_RUN),
	"SuggestionService.DeclineSuggestion":  adds(glintv1.AuditAction_AUDIT_ACTION_CONTEXT_SUGGESTION_DECLINED),
	"SuggestionService.WithdrawSuggestion": adds(glintv1.AuditAction_AUDIT_ACTION_CONTEXT_SUGGESTION_WITHDRAWN),
	"SuggestionService.GetContextGuide":    not("it's the same for everyone"),

	"SettingsService.GetGeneral":           not("it only reads settings, for admins"),
	"SettingsService.UpdateGeneral":        adds(glintv1.AuditAction_AUDIT_ACTION_SETTINGS_CHANGED),
	"SettingsService.GetAiSettings":        not("it only reads settings, for admins"),
	"SettingsService.UpdateAiSettings":     adds(glintv1.AuditAction_AUDIT_ACTION_SETTINGS_CHANGED),
	"SettingsService.GetImageSettings":     not("it only reads settings, for admins"),
	"SettingsService.UpdateImageSettings":  adds(glintv1.AuditAction_AUDIT_ACTION_SETTINGS_CHANGED),
	"SettingsService.StartImageCheck":      not("it tries the bucket from the Admin's browser, and changes no setting"),
	"SettingsService.FinishImageCheck":     not("it tries the bucket from the Admin's browser, and changes no setting"),
	"SettingsService.UpdateChartColors":    adds(glintv1.AuditAction_AUDIT_ACTION_SETTINGS_CHANGED),
	"SettingsService.ListUsers":            not("it only reads settings, for admins"),
	"SettingsService.UpdateUser":           adds(glintv1.AuditAction_AUDIT_ACTION_USER_ROLE_CHANGED),
	"SettingsService.DeactivateUser":       adds(glintv1.AuditAction_AUDIT_ACTION_USER_DEACTIVATED),
	"SettingsService.ReactivateUser":       adds(glintv1.AuditAction_AUDIT_ACTION_USER_REACTIVATED),
	"SettingsService.CreateInvitation":     adds(glintv1.AuditAction_AUDIT_ACTION_INVITATION_CREATED),
	"SettingsService.UpdateInvitation":     adds(glintv1.AuditAction_AUDIT_ACTION_INVITATION_CHANGED),
	"SettingsService.ResendInvitation":     adds(glintv1.AuditAction_AUDIT_ACTION_INVITATION_RESENT),
	"SettingsService.CreateInvitationLink": adds(glintv1.AuditAction_AUDIT_ACTION_INVITATION_LINK_CREATED),
	"SettingsService.RevokeInvitation":     adds(glintv1.AuditAction_AUDIT_ACTION_INVITATION_REVOKED),
	"SettingsService.CreateSignInLink":     adds(glintv1.AuditAction_AUDIT_ACTION_SIGN_IN_LINK_CREATED),
	"SettingsService.SetUserGroups":        adds(glintv1.AuditAction_AUDIT_ACTION_USER_GROUPS_CHANGED),
	"SettingsService.ListGroups":           not("it only reads settings, for admins"),
	"SettingsService.GetGroup":             not("it only reads settings, for admins"),
	"SettingsService.CreateGroup":          adds(glintv1.AuditAction_AUDIT_ACTION_GROUP_CREATED),
	"SettingsService.RenameGroup":          adds(glintv1.AuditAction_AUDIT_ACTION_GROUP_RENAMED),
	"SettingsService.DeleteGroup":          adds(glintv1.AuditAction_AUDIT_ACTION_GROUP_DELETED),
	"SettingsService.AddGroupMembers":      adds(glintv1.AuditAction_AUDIT_ACTION_GROUP_MEMBERS_CHANGED),
	"SettingsService.RemoveGroupMember":    adds(glintv1.AuditAction_AUDIT_ACTION_GROUP_MEMBERS_CHANGED),

	"StatusService.GetStatus": not("it only says that Glint works"),
}
