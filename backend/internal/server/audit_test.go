package server_test

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"slices"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"
	"github.com/jackc/pgx/v5"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/gen/glint/v1/glintv1connect"
	"github.com/falsaffa/glint/backend/internal/audit"
	"github.com/falsaffa/glint/backend/internal/audit/audittest"
	"github.com/falsaffa/glint/backend/internal/email/emailtest"
	"github.com/falsaffa/glint/backend/internal/server"
)

// follower reads the audit log as it grows.
type follower struct {
	a    *app
	last int64
	// seen are the actions of every entry so far.
	seen map[string]bool
}

func (a *app) follow(seen map[string]bool) *follower { return &follower{a: a, seen: seen} }

// more returns the entries since the last call, one to a line: who did what
// to what, the detail in brackets, and what changed.
func (f *follower) more(t *testing.T) []string {
	t.Helper()
	audittest.Flush(t, f.a.log)
	rows, err := f.a.pool.Query(t.Context(), `
		SELECT e.id, e.action, e.actor_kind, e.actor_name, e.app, e.target_kind, e.target_name, e.detail, e.changes, e.ip,
			coalesce(q.outcome, ''), coalesce(q.for_name, ''), coalesce(s.sql, '')
		FROM audit_events e LEFT JOIN audit_queries q ON q.event_id = e.id LEFT JOIN audit_sql s ON s.hash = q.sql_hash
		WHERE e.id > $1 ORDER BY e.created_at, e.id`, f.last)
	if err != nil {
		t.Fatal(err)
	}
	lines, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (string, error) {
		var (
			action, who, name, app, kind, target, detail, ip, outcome, forName, sql string
			changes                                                                 []audit.Change
			id                                                                      int64
		)
		if err := row.Scan(&id, &action, &who, &name, &app, &kind, &target, &detail, &changes, &ip, &outcome, &forName, &sql); err != nil {
			return "", err
		}
		f.last = max(f.last, id)
		f.seen[action] = true
		if ip == "" {
			t.Errorf("%s has no address", action)
		}
		line := name
		if who != "user" {
			line += " (" + who + ")"
		}
		if app != "" {
			line += " with an app"
		}
		line += ": " + action
		if kind != "" {
			line += " " + kind + " " + target
		}
		if detail != "" {
			line += " [" + detail + "]"
		}
		for _, c := range changes {
			line += fmt.Sprintf(" | %s: %s > %s", c.What, c.Before, c.After)
		}
		if outcome != "" {
			line += " " + outcome
			if forName != "" {
				line += " for " + forName
			}
			line += ": " + sql
		}
		return line, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return lines
}

// want checks the entries since the last call.
func (f *follower) want(t *testing.T, want ...string) {
	t.Helper()
	if got := f.more(t); !slices.Equal(got, want) {
		t.Errorf("recorded:\n  %s\nwant:\n  %s", strings.Join(got, "\n  "), strings.Join(want, "\n  "))
	}
}

// must returns a call's answer, for calls that should work.
func must[Req, Res any](t *testing.T, call func(context.Context, *connect.Request[Req]) (*connect.Response[Res], error), in *Req) *Res {
	t.Helper()
	res, err := call(t.Context(), connect.NewRequest(in))
	if err != nil {
		t.Fatalf("%T: %v", in, err)
	}
	return res.Msg
}

// grantTo gives a user or group a level.
func grantTo(p *glintv1.Principal, level glintv1.FolderAccess) []*glintv1.FolderGrant {
	return []*glintv1.FolderGrant{{Principal: p, Level: level}}
}

func userPrincipal(id string) *glintv1.Principal {
	return &glintv1.Principal{Who: &glintv1.Principal_UserId{UserId: id}}
}

// Everything that the API says it records is, by everyone who can do it. A new
// action fails this test until something here does it.
func TestEverythingIsInTheAuditLog(t *testing.T) {
	seen := map[string]bool{}
	t.Run("people", func(t *testing.T) { recordsPeople(t, seen) })
	t.Run("content", func(t *testing.T) { recordsContent(t, seen) })
	t.Run("context", func(t *testing.T) { recordsContext(t, seen) })
	for number, name := range glintv1.AuditAction_name {
		if action := audit.ActionName(glintv1.AuditAction(number)); number != 0 && !seen[action] {
			t.Errorf("nothing here records %s. Do what it's for in this test, so it's known to be recorded.", name)
		}
	}
}

func recordsPeople(t *testing.T, seen map[string]bool) {
	a := newApp(t)
	log := a.follow(seen)
	log.last = -1
	// Adding the provider for the test isn't a request, so has no address.
	if _, err := a.pool.Exec(t.Context(), `DELETE FROM audit_events`); err != nil {
		t.Fatal(err)
	}

	// Setting up, with a passkey.
	client, k := browser(t), newAuthenticator(t, a.url)
	from := audit.WithOrigin(t.Context(), audit.Origin{Actor: audit.Actor{Kind: audit.Command, Name: "The glint command"}, IP: "console"})
	token, err := a.auth.Store().CreateSetupLink(from)
	if err != nil {
		t.Fatal(err)
	}
	if status, body := a.register(t, client, k, map[string]string{
		"purpose": "setup", "token": token, "name": "Ada", "email": "ada@example.com",
	}); status != http.StatusOK {
		t.Fatalf("setting up: %d %s", status, body)
	}
	log.want(t, "The glint command (command): setup_link_created",
		"Ada: user_joined [Set up Glint, as its first Admin]", "Ada: signed_in [With the setup link]")

	// Her ways in.
	if status, body := a.register(t, client, newAuthenticator(t, a.url), map[string]string{"purpose": "add"}); status != http.StatusOK {
		t.Fatalf("adding: %d %s", status, body)
	}
	a.provider.email = "ada@example.com"
	a.link(t, client, "acme")
	account := glintv1connect.NewAccountServiceClient(client, a.url)
	ways := must(t, account.ListWaysIn, &glintv1.ListWaysInRequest{})
	must(t, account.RemovePasskey, &glintv1.RemovePasskeyRequest{Id: ways.Passkeys[1].Id})
	must(t, account.UnlinkIdentity, &glintv1.UnlinkIdentityRequest{Id: ways.Identities[0].Id})
	log.want(t, "Ada: passkey_added", "Ada: identity_linked identity_provider Acme SSO",
		"Ada: passkey_removed [Passkey 2]", "Ada: identity_unlinked identity_provider Acme SSO")

	must(t, glintv1connect.NewSessionServiceClient(client, a.url).SignOut, &glintv1.SignOutRequest{})
	if status, body := a.passkeySignIn(t, client, k); status != http.StatusOK {
		t.Fatalf("signing in: %d %s", status, body)
	}
	log.want(t, "Ada: signed_out", "Ada: signed_in [With a passkey]")

	// Invitations.
	admin := glintv1connect.NewSettingsServiceClient(client, a.url)
	invitation := must(t, admin.CreateInvitation, &glintv1.CreateInvitationRequest{Name: "Cy", Email: "cy@example.com", Role: glintv1.Role_ROLE_VIEWER}).Invitation.Id
	must(t, admin.UpdateInvitation, &glintv1.UpdateInvitationRequest{Id: invitation, Role: glintv1.Role_ROLE_EDITOR})
	must(t, admin.UpdateInvitation, &glintv1.UpdateInvitationRequest{Id: invitation, Role: glintv1.Role_ROLE_EDITOR})
	must(t, admin.ResendInvitation, &glintv1.ResendInvitationRequest{Id: invitation})
	must(t, admin.CreateInvitationLink, &glintv1.CreateInvitationLinkRequest{Id: invitation})
	must(t, admin.RevokeInvitation, &glintv1.RevokeInvitationRequest{Id: invitation})
	log.want(t, "Ada: invitation_created invitation Cy [To cy@example.com] | Role:  > Viewer",
		"Ada: invitation_changed invitation Cy [To cy@example.com] | Role: Viewer > Editor",
		"Ada: invitation_resent invitation Cy [To cy@example.com]", "Ada: invitation_link_created invitation Cy [To cy@example.com]",
		"Ada: invitation_revoked invitation Cy [To cy@example.com]")

	// Ben joins with the provider, and what it calls them changes.
	_, ben := a.join(t, "Ben", "ben@example.com", "editor")
	log.want(t, "Tess Ting: user_joined [As an Editor]", "Tess Ting: signed_in [With an invitation]")
	a.provider.email = "ben.new@example.com"
	a.signIn(t, browser(t))
	log.want(t, "Tess Ting: user_details_changed user Tess Ting [From Acme SSO] | Email: ben@example.com > ben.new@example.com",
		"Tess Ting: signed_in [With Acme SSO]")

	// Someone who isn't invited is recorded once, however often they try.
	a.provider.subject, a.provider.email = "stranger", "eve@example.com"
	a.signIn(t, browser(t))
	a.signIn(t, browser(t))
	log.want(t, "Tess Ting (unknown): sign_in_refused [They haven't been invited]")

	must(t, admin.UpdateUser, &glintv1.UpdateUserRequest{Id: ben, Role: glintv1.Role_ROLE_VIEWER})
	must(t, admin.UpdateUser, &glintv1.UpdateUserRequest{Id: ben, Role: glintv1.Role_ROLE_VIEWER})
	must(t, admin.CreateSignInLink, &glintv1.CreateSignInLinkRequest{UserId: ben})
	must(t, admin.DeactivateUser, &glintv1.DeactivateUserRequest{Id: ben})
	a.provider.subject, a.provider.email = "subject-ben", "ben.new@example.com"
	a.signIn(t, browser(t))
	must(t, admin.ReactivateUser, &glintv1.ReactivateUserRequest{Id: ben})
	log.want(t, "Ada: user_role_changed user Tess Ting | Role: Editor > Viewer", "Ada: sign_in_link_created user Tess Ting",
		"Ada: user_deactivated user Tess Ting", "Tess Ting: sign_in_refused [Their account is deactivated]", "Ada: user_reactivated user Tess Ting")

	// Groups.
	group := must(t, admin.CreateGroup, &glintv1.CreateGroupRequest{Name: "Finance"}).Group.Id
	must(t, admin.RenameGroup, &glintv1.RenameGroupRequest{Id: group, Name: "Money"})
	must(t, admin.AddGroupMembers, &glintv1.AddGroupMembersRequest{GroupId: group, UserIds: []string{ben}})
	must(t, admin.AddGroupMembers, &glintv1.AddGroupMembersRequest{GroupId: group, UserIds: []string{ben}})
	must(t, admin.RemoveGroupMember, &glintv1.RemoveGroupMemberRequest{GroupId: group, UserId: ben})
	must(t, admin.SetUserGroups, &glintv1.SetUserGroupsRequest{UserId: ben, GroupIds: []string{group}})
	must(t, admin.DeleteGroup, &glintv1.DeleteGroupRequest{Id: group})
	log.want(t, "Ada: group_created group Finance", "Ada: group_renamed group Money | Name: Finance > Money",
		"Ada: group_members_changed group Money | Added:  > Tess Ting", "Ada: group_members_changed group Money | Removed: Tess Ting > ",
		"Ada: user_groups_changed user Tess Ting | Groups:  > Money", "Ada: group_deleted group Money | Members: Tess Ting > ")

	// Settings, where saving the same again changes nothing.
	for range 2 {
		must(t, admin.UpdateGeneral, &glintv1.UpdateGeneralRequest{General: &glintv1.General{TopLevelFolders: glintv1.TopLevelFolders_TOP_LEVEL_FOLDERS_ADMINS}})
		must(t, admin.UpdateAiSettings, &glintv1.UpdateAiSettingsRequest{Settings: &glintv1.AiSettings{McpEnabled: true}})
		must(t, admin.UpdateChartColors, &glintv1.UpdateChartColorsRequest{Colors: &glintv1.ChartColors{
			Light: &glintv1.ChartColorSet{Palette: make([]string, 8), Positive: "#00aa00"},
		}})
	}
	log.want(t, "Ada: settings_changed settings General | Who can create folders at the top level: Editors and Admins > Only Admins",
		"Ada: settings_changed settings AI | AI apps can use Glint: Off > On",
		"Ada: settings_changed settings Chart colors | Light mode positive color: Glint's own > #00aa00")

	// Email, with a mail server that needs no password. A test email isn't recorded.
	mail := glintv1connect.NewEmailServiceClient(client, a.url)
	mailServer := emailtest.Start(t)
	for range 2 {
		must(t, mail.UpdateEmailSettings, &glintv1.UpdateEmailSettingsRequest{
			Server: "127.0.0.1", Port: uint32(mailServer.Port), Encryption: glintv1.EmailEncryption_EMAIL_ENCRYPTION_NONE, FromAddress: "glint@example.com",
		})
	}
	must(t, mail.SendTestEmail, &glintv1.SendTestEmailRequest{})
	must(t, mail.DeleteEmailSettings, &glintv1.DeleteEmailSettingsRequest{})
	address := fmt.Sprintf("127.0.0.1:%d", mailServer.Port)
	log.want(t, "Ada: settings_changed settings Email | Server:  > "+address+" | Encryption:  > None | From address:  > glint@example.com",
		"Ada: settings_changed settings Email | Server: "+address+" >  | Encryption: None >  | From address: glint@example.com > ")

	// Identity providers, and what they do through SCIM.
	providers := glintv1connect.NewIdentityProviderServiceClient(client, a.url)
	other := newFakeProvider(t)
	must(t, providers.CreateIdentityProvider, &glintv1.CreateIdentityProviderRequest{Id: "other", Name: "Other", Issuer: other.url, ClientId: "glint", ClientSecret: "hush-hush"})
	secret := "hush-again"
	must(t, providers.UpdateIdentityProvider, &glintv1.UpdateIdentityProviderRequest{Id: "other", Name: "Another", ClientId: "glint", ClientSecret: &secret, Enabled: true})
	scimToken := must(t, providers.SetUpScim, &glintv1.SetUpScimRequest{Id: "other", Role: glintv1.Role_ROLE_VIEWER}).Token
	must(t, providers.UpdateScim, &glintv1.UpdateScimRequest{Id: "other", AddsPeople: true, Role: glintv1.Role_ROLE_EDITOR})
	log.want(t, "Ada: provider_created identity_provider Other ["+other.url+"]",
		"Ada: provider_changed identity_provider Another | Name: Other > Another | Client secret:  > New",
		"Ada: scim_token_created identity_provider Another | Adds people:  > Only invited people",
		"Ada: scim_changed identity_provider Another | Adds people: Only invited people > Yes, as an Editor")

	person := func(email, name string) map[string]any {
		return map[string]any{"schemas": []string{"urn:ietf:params:scim:schemas:core:2.0:User"}, "userName": email, "displayName": name, "active": true}
	}
	_, dee := a.scim(t, scimToken, http.MethodPost, "/Users", person("dee@example.com", "Dee"))
	id := dee["id"].(string)
	a.scim(t, scimToken, http.MethodPut, "/Users/"+id, person("dee@example.com", "Dee Dee"))
	a.scim(t, scimToken, http.MethodPut, "/Users/"+id, person("dee@example.com", "Dee Dee"))
	if status, _ := a.scim(t, scimToken, http.MethodDelete, "/Users/"+id, nil); status != http.StatusNoContent {
		t.Fatalf("removing them: %d", status)
	}
	a.scim(t, scimToken, http.MethodPost, "/Users", person("ben.new@example.com", "Ben"))
	log.want(t, "Another (identity_provider): user_added user Dee [As an Editor]",
		"Another (identity_provider): user_details_changed user Dee Dee | Name: Dee > Dee Dee",
		"Another (identity_provider): user_deactivated user Dee Dee", "Another (identity_provider): user_unmanaged user Dee Dee",
		"Another (identity_provider): user_managed user Tess Ting")
	must(t, providers.TurnOffScim, &glintv1.TurnOffScimRequest{Id: "other"})
	must(t, providers.DeleteIdentityProvider, &glintv1.DeleteIdentityProviderRequest{Id: "other"})
	log.want(t, "Ada: scim_turned_off identity_provider Another", "Ada: provider_deleted identity_provider Another ["+other.url+"]")

	// Its own options. Turning it off is the last entry until it's on again.
	options := glintv1connect.NewAuditServiceClient(client, a.url)
	set := func(on, queries bool, days int32) {
		t.Helper()
		must(t, options.UpdateAuditSettings, &glintv1.UpdateAuditSettingsRequest{Settings: &glintv1.AuditSettings{Enabled: on, RecordQueries: queries, KeepDays: days}})
	}
	set(true, true, 14)
	set(false, true, 14)
	must(t, admin.CreateGroup, &glintv1.CreateGroupRequest{Name: "Unseen"})
	set(true, true, 14)
	log.want(t, "Ada: audit_changed settings Audit log | Record every query: Off > On | Keep entries for: 30 days > 14 days",
		"Ada: audit_turned_off settings Audit log", "Ada: audit_turned_on settings Audit log")

	// No secret, token, or link is in it anywhere.
	var all string
	if err := a.pool.QueryRow(t.Context(), `SELECT string_agg(e::text, ' ') FROM audit_events e`).Scan(&all); err != nil {
		t.Fatal(err)
	}
	for _, hidden := range []string{"hush", token, scimToken, "glint_scim_"} {
		if strings.Contains(all, hidden) {
			t.Errorf("%q is in the audit log", hidden)
		}
	}
}

func recordsContent(t *testing.T, seen map[string]bool) {
	m := newMCPApp(t)
	m.join(t, "Ben", "ben@example.com", "editor")
	benClient := browser(t)
	m.signIn(t, benClient)
	ben, err := m.currentUser(t, benClient)
	if err != nil {
		t.Fatal(err)
	}
	ada, err := m.currentUser(t, m.person)
	if err != nil {
		t.Fatal(err)
	}
	adaToo := &glintv1.FolderGrant{Principal: userPrincipal(ada.Id), Level: glintv1.FolderAccess_FOLDER_ACCESS_ADMIN}
	m.exec(t, `UPDATE users SET name = 'Ben' WHERE id = $1`, ben.Id)
	m.exec(t, `UPDATE users SET name = 'Ada' WHERE id <> $1`, ben.Id)
	m.exec(t, `DELETE FROM audit_events`)
	log := m.follow(seen)
	log.last = -1

	// Folders.
	folderAPI := glintv1connect.NewFolderServiceClient(m.person, m.url)
	folder := must(t, folderAPI.CreateFolder, &glintv1.CreateFolderRequest{Name: "Money"}).Folder.Id
	inner := must(t, folderAPI.CreateFolder, &glintv1.CreateFolderRequest{Name: "Pay", ParentId: folder}).Folder.Id
	must(t, folderAPI.RenameFolder, &glintv1.RenameFolderRequest{Id: inner, Name: "Payroll"})
	must(t, folderAPI.MoveFolder, &glintv1.MoveFolderRequest{Id: inner})
	must(t, folderAPI.SetFolderGrants, &glintv1.SetFolderGrantsRequest{FolderId: folder, Grants: append(grantTo(userPrincipal(ben.Id), glintv1.FolderAccess_FOLDER_ACCESS_VIEWER), adaToo)})
	log.want(t, "Ada: content_created folder Money [In Top level]", "Ada: content_created folder Pay [In Money]",
		"Ada: content_renamed folder Payroll | Name: Pay > Payroll", "Ada: content_moved folder Payroll | Folder: Money > Top level",
		"Ada: content_shared folder Money | Ben:  > Viewer")

	// Charts.
	chartAPI := glintv1connect.NewChartServiceClient(m.person, m.url)
	input := func(name, sql string) *glintv1.ChartInput {
		return &glintv1.ChartInput{Name: name, ConnectionId: m.connectionID, Query: sql, Config: `{"version":1,"type":"table"}`}
	}
	const orders = "SELECT region, total FROM orders WHERE region IN ('North')"
	chart := must(t, chartAPI.CreateChart, &glintv1.CreateChartRequest{FolderId: inner, Input: input("Orders", "SELECT 1")}).Chart
	filtered := input("Orders", orders)
	filtered.Filters = []*glintv1.ChartFilter{{Id: "4a4b1c0e-5a5b-4c57-8f55-0d8f5a1c2b3d", Name: "Region", Kind: glintv1.FilterKind_FILTER_KIND_TEXT, Targets: textTargets(t, m, orders)}}
	chart = must(t, chartAPI.UpdateChart, &glintv1.UpdateChartRequest{Id: chart.Id, Version: chart.Version, Input: filtered}).Chart
	// The same again changes nothing.
	must(t, chartAPI.UpdateChart, &glintv1.UpdateChartRequest{Id: chart.Id, Version: chart.Version, Input: filtered})
	must(t, chartAPI.RenameChart, &glintv1.RenameChartRequest{Id: chart.Id, Name: "Sales"})
	must(t, chartAPI.MoveChart, &glintv1.MoveChartRequest{Id: chart.Id, FolderId: folder})
	log.want(t, "Ada: content_created chart Orders [In Payroll]", "Ada: content_opened chart Orders",
		"Ada: content_changed chart Orders [Changed SQL and filters]", "Ada: content_renamed chart Sales | Name: Orders > Sales",
		"Ada: content_moved chart Sales | Folder: Payroll > Money")

	// Nothing about queries is kept until an admin turns that on.
	must(t, chartAPI.RunChart, &glintv1.RunChartRequest{ChartId: chart.Id})
	log.want(t)
	if n := m.count(t, "audit_sql"); n != 0 {
		t.Errorf("kept %d queries' SQL before that was on", n)
	}
	must(t, glintv1connect.NewAuditServiceClient(m.person, m.url).UpdateAuditSettings, &glintv1.UpdateAuditSettingsRequest{
		Settings: &glintv1.AuditSettings{Enabled: true, RecordQueries: true, KeepDays: 30},
	})
	log.want(t, "Ada: audit_changed settings Audit log | Record every query: Off > On")

	// Opening the folder and the chart, as Ben, once an hour each. Their
	// queries are all recorded.
	bens := glintv1connect.NewChartServiceClient(benClient, m.url)
	for range 2 {
		must(t, bens.ListCharts, &glintv1.ListChartsRequest{FolderId: folder})
		must(t, bens.RunChart, &glintv1.RunChartRequest{ChartId: chart.Id})
	}
	must(t, bens.ListChartFilterValues, &glintv1.ListChartFilterValuesRequest{ChartId: chart.Id, Target: filtered.Filters[0].Targets[0]})
	log.want(t, "Ben: content_opened folder Money", "Ben: content_opened chart Sales", "Ben: query_run connection Shop worked for Sales: "+orders,
		"Ben: query_run connection Shop worked for Sales: "+orders,
		`Ben: values_listed connection Shop [orders.region] worked for Sales: SELECT DISTINCT "region"::text FROM "public"."orders" WHERE "region" IS NOT NULL ORDER BY 1 LIMIT 501`)
	if n := m.count(t, "audit_sql"); n != 2 {
		t.Errorf("kept %d different SQL texts, want each once", n)
	}

	// Queries that fail and that aren't allowed. Neither the database's words
	// nor the results are kept.
	bensQueries := glintv1connect.NewQueryServiceClient(benClient, m.url)
	if _, err := bensQueries.RunQuery(t.Context(), connect.NewRequest(&glintv1.RunQueryRequest{ConnectionId: m.connectionID, Query: "SELECT * FROM salaries"})); connect.CodeOf(err) != connect.CodePermissionDenied {
		t.Fatalf("got %v", err)
	}
	if _, err := bens.ShowNewChart(t.Context(), connect.NewRequest(&glintv1.ShowNewChartRequest{Name: "x", ConnectionId: m.connectionID, Query: "SELECT 2", Config: `{"version":1,"type":"table"}`})); connect.CodeOf(err) != connect.CodePermissionDenied {
		t.Fatalf("got %v", err)
	}
	queries := glintv1connect.NewQueryServiceClient(m.person, m.url)
	must(t, queries.RunQuery, &glintv1.RunQueryRequest{ConnectionId: m.connectionID, Query: "SELECT region::int FROM orders"})
	log.want(t, "Ben: query_run connection Shop refused: SELECT * FROM salaries", "Ben: query_run connection Shop refused: SELECT 2",
		"Ada: query_run connection Shop failed: SELECT region::int FROM orders")
	var code, kept string
	if err := m.pool.QueryRow(t.Context(), `
		SELECT (SELECT error_code FROM audit_queries WHERE outcome = 'failed'),
			(SELECT string_agg(e::text, ' ') FROM audit_events e) || (SELECT string_agg(q::text, ' ') FROM audit_queries q)`).Scan(&code, &kept); err != nil {
		t.Fatal(err)
	}
	if code != "22P02" || strings.Contains(kept, "North") || strings.Contains(kept, "invalid input") {
		t.Errorf("got code %s, and kept %s", code, kept)
	}

	// Sharing with a person, a group, and everyone.
	must(t, chartAPI.SetChartGrants, &glintv1.SetChartGrantsRequest{ChartId: chart.Id, Grants: grantTo(userPrincipal(ben.Id), glintv1.FolderAccess_FOLDER_ACCESS_EDITOR)})
	must(t, chartAPI.SetChartGrants, &glintv1.SetChartGrantsRequest{ChartId: chart.Id, Grants: grantTo(userPrincipal(ben.Id), glintv1.FolderAccess_FOLDER_ACCESS_EDITOR)})
	contentAPI := glintv1connect.NewContentServiceClient(m.person, m.url)
	must(t, contentAPI.ListContentItems, &glintv1.ListContentItemsRequest{FolderId: folder})
	must(t, contentAPI.SetContentGrants, &glintv1.SetContentGrantsRequest{FolderId: folder, Grants: []*glintv1.FolderGrant{adaToo}})
	connectionAPI := glintv1connect.NewConnectionServiceClient(m.person, m.url)
	must(t, connectionAPI.SetConnectionGrants, &glintv1.SetConnectionGrantsRequest{ConnectionId: m.connectionID, Principals: []*glintv1.Principal{userPrincipal(ben.Id)}})
	log.want(t, "Ada: content_shared chart Sales | Ben:  > Editor", "Ada: content_opened folder Money [In Settings › Content]",
		"Ada: content_shared folder Money | Ben: Viewer > ", "Ada: connection_shared connection Shop | Ben:  > Can query")

	// Dashboards.
	dashboardAPI := glintv1connect.NewDashboardServiceClient(m.person, m.url)
	place := func(row int32) *glintv1.GridPlace { return &glintv1.GridPlace{Row: row, Width: 16, Height: 8} }
	one := &glintv1.DashboardChart{Title: "One", ConnectionId: m.connectionID, Query: "SELECT 1", Config: `{"version":1,"type":"table"}`, Place: place(0)}
	d := must(t, dashboardAPI.CreateDashboard, &glintv1.CreateDashboardRequest{FolderId: folder, Input: &glintv1.DashboardInput{Name: "Shop", Charts: []*glintv1.DashboardChart{one}}}).Dashboard
	must(t, dashboardAPI.RunDashboardChart, &glintv1.RunDashboardChartRequest{DashboardId: d.Id, ChartId: d.Charts[0].Id})
	first := d.Charts[0]
	first.Place = place(8)
	two := &glintv1.DashboardChart{Title: "Two", ConnectionId: m.connectionID, Query: "SELECT 2", Config: `{"version":1,"type":"table"}`, Place: place(0)}
	d = must(t, dashboardAPI.UpdateDashboard, &glintv1.UpdateDashboardRequest{Id: d.Id, Version: d.Version, Input: &glintv1.DashboardInput{Name: "Shop", Charts: []*glintv1.DashboardChart{first, two}}}).Dashboard
	d = must(t, dashboardAPI.UpdateDashboard, &glintv1.UpdateDashboardRequest{Id: d.Id, Version: d.Version, Input: &glintv1.DashboardInput{Name: "Shop", Charts: d.Charts}}).Dashboard
	first.Query = "SELECT 3"
	must(t, dashboardAPI.UpdateDashboardChart, &glintv1.UpdateDashboardChartRequest{DashboardId: d.Id, Chart: first})
	must(t, dashboardAPI.RenameDashboard, &glintv1.RenameDashboardRequest{Id: d.Id, Name: "Store"})
	must(t, dashboardAPI.MoveDashboard, &glintv1.MoveDashboardRequest{Id: d.Id, FolderId: inner})
	must(t, dashboardAPI.SetDashboardGrants, &glintv1.SetDashboardGrantsRequest{DashboardId: d.Id, Grants: grantTo(userPrincipal(ben.Id), glintv1.FolderAccess_FOLDER_ACCESS_VIEWER)})
	must(t, dashboardAPI.DeleteDashboard, &glintv1.DeleteDashboardRequest{Id: d.Id})
	log.want(t, "Ada: content_created dashboard Shop [In Money]", "Ada: content_opened dashboard Shop", "Ada: query_run connection Shop [One] worked for Shop: SELECT 1",
		"Ada: content_changed dashboard Shop [Changed layout] | Chart:  > Two", "Ada: content_changed dashboard Shop [Changed “One”]",
		"Ada: content_renamed dashboard Store | Name: Shop > Store", "Ada: content_moved dashboard Store | Folder: Money > Payroll",
		"Ada: content_shared dashboard Store | Ben:  > Viewer", "Ada: content_deleted dashboard Store [In Payroll]")
	must(t, chartAPI.DeleteChart, &glintv1.DeleteChartRequest{Id: chart.Id})
	must(t, folderAPI.DeleteFolder, &glintv1.DeleteFolderRequest{Id: folder})
	log.want(t, "Ada: content_deleted chart Sales [In Money]", "Ada: content_deleted folder Money [In Top level]")

	// Through an AI app, which is named.
	ai := m.connectAI(t, "read change")
	ask(t, ai, "run_query", map[string]any{"connection_id": m.connectionID, "sql": "SELECT 1"})
	log.want(t, "Ada: app_connected app Local AI app [Can read and make changes]", "Ada with an app: query_run connection Shop worked: SELECT 1")
	// By then it has said what it's called.
	apps := glintv1connect.NewAppServiceClient(m.person, m.url)
	connected := must(t, apps.ListConnectedApps, &glintv1.ListConnectedAppsRequest{}).Apps
	must(t, apps.DisconnectApp, &glintv1.DisconnectAppRequest{Id: connected[0].Id})
	log.want(t, "Ada: app_disconnected app test")

	// Connections, without their passwords.
	must(t, glintv1connect.NewSchemaServiceClient(m.person, m.url).SyncSchema, &glintv1.SyncSchemaRequest{ConnectionId: m.connectionID})
	c := must(t, connectionAPI.GetConnection, &glintv1.GetConnectionRequest{Id: m.connectionID}).Connection
	settings := &glintv1.ConnectionInput{
		Name: "Store", Host: c.Host, Port: c.Port, Database: c.Database, Username: c.Username, SslMode: c.SslMode, TimeZone: "America/New_York",
	}
	must(t, connectionAPI.UpdateConnection, &glintv1.UpdateConnectionRequest{Id: c.Id, Input: settings})
	must(t, connectionAPI.UpdateConnection, &glintv1.UpdateConnectionRequest{Id: c.Id, Input: settings})
	must(t, connectionAPI.DeleteConnection, &glintv1.DeleteConnectionRequest{Id: c.Id})
	log.want(t, "Ada: connection_synced connection Shop",
		"Ada: connection_changed connection Store | Name: Shop > Store | Time zone: UTC > America/New_York", "Ada: connection_deleted connection Store")
	settings.Password = m.password
	must(t, connectionAPI.CreateConnection, &glintv1.CreateConnectionRequest{Input: settings})
	log.want(t, fmt.Sprintf("Ada: connection_created connection Store | Host:  > %s | Port:  > %d | Database:  > %s | Username:  > %s | SSL mode:  > disable | Queries at once:  > 8 | Time zone:  > America/New_York",
		c.Host, c.Port, c.Database, c.Username))
}

// The organization's context is recorded, and people's own isn't.
func recordsContext(t *testing.T, seen map[string]bool) {
	m := newMCPApp(t)
	benClient := m.adaAndBen(t)
	m.exec(t, `UPDATE settings SET audit_queries = true`)
	m.exec(t, `DELETE FROM audit_events`)
	log := m.follow(seen)

	// An admin's changes, and what they say is only in the entry's history.
	api, bens := glintv1connect.NewContextServiceClient(m.person, m.url), glintv1connect.NewContextServiceClient(benClient, m.url)
	word := func(name, meaning string, others ...string) *glintv1.ContextInput {
		return &glintv1.ContextInput{Type: glintv1.ContextType_CONTEXT_TYPE_GLOSSARY, Name: name, Meaning: meaning, OtherNames: others, Everywhere: true}
	}
	e := must(t, api.CreateContext, &glintv1.CreateContextRequest{Input: word("Churn", "They left")}).Entry
	e = must(t, api.UpdateContext, &glintv1.UpdateContextRequest{Id: e.Id, Version: e.Version, Input: word("Churn", "They left for good", "Attrition")}).Entry
	e = must(t, api.UpdateContext, &glintv1.UpdateContextRequest{Id: e.Id, Version: e.Version, Input: word("Churn", "They left for good", "Attrition")}).Entry
	e = must(t, api.UpdateContext, &glintv1.UpdateContextRequest{Id: e.Id, Version: e.Version, Input: word("Lost customers", "They left for good", "Attrition")}).Entry
	log.want(t, "Ada: content_created context Churn", "Ada: content_changed context Churn [Changed other names and meaning]",
		"Ada: content_renamed context Lost customers | Name: Churn > Lost customers")

	// Ben's own aren't anyone else's, until an admin adds one for everyone.
	own := must(t, bens.SaveContext, &glintv1.SaveContextRequest{Input: word("Whale", "A big customer"), Confirmed: true}).Entry
	other := must(t, bens.SaveContext, &glintv1.SaveContextRequest{Input: word("Minnow", "A small one"), Confirmed: true}).Entry
	must(t, bens.ForgetContext, &glintv1.ForgetContextRequest{Id: other.Id})
	log.want(t)
	must(t, api.CreateContext, &glintv1.CreateContextRequest{Input: word("Whale", "A big customer"), FromId: own.Id})
	log.want(t, "Ada: content_created context Whale [From Ben's own]")

	// Suggestions, and what admins do about them.
	suggest, decide := glintv1connect.NewSuggestionServiceClient(benClient, m.url), glintv1connect.NewSuggestionServiceClient(m.person, m.url)
	id := must(t, suggest.SuggestContext, &glintv1.SuggestContextRequest{Input: word("Trial", "Before they pay"), Reason: "Support asks"}).Id
	must(t, decide.ApproveSuggestion, &glintv1.ApproveSuggestionRequest{Id: id})
	change := &glintv1.SuggestContextRequest{Id: e.Id, Version: e.Version, Input: word("Lost customers", "Gone", "Attrition"), Reason: "Simpler"}
	must(t, decide.DeclineSuggestion, &glintv1.DeclineSuggestionRequest{Id: must(t, suggest.SuggestContext, change).Id, Reason: "Too short"})
	must(t, suggest.WithdrawSuggestion, &glintv1.WithdrawSuggestionRequest{Id: must(t, suggest.SuggestContext, change).Id})
	must(t, decide.ApproveSuggestion, &glintv1.ApproveSuggestionRequest{Id: must(t, suggest.SuggestContext, change).Id, Version: e.Version})
	e = must(t, api.GetContext, &glintv1.GetContextRequest{Ids: []string{e.Id}}).Entries[0]
	must(t, decide.ApproveSuggestion, &glintv1.ApproveSuggestionRequest{
		Id: must(t, suggest.SuggestContext, &glintv1.SuggestContextRequest{Id: e.Id, Version: e.Version, Remove: true, Reason: "Unused"}).Id, Version: e.Version,
	})
	log.want(t, "Ben: context_suggested context Trial [To add it]", "Ada: content_created context Trial [Suggested by Ben]",
		"Ben: context_suggested context Lost customers [To change it]", "Ada: context_suggestion_declined context Lost customers [Suggested by Ben]",
		"Ben: context_suggested context Lost customers [To change it]", "Ben: context_suggestion_withdrawn context Lost customers",
		"Ben: context_suggested context Lost customers [To change it]", "Ada: content_changed context Lost customers [Changed meaning. Suggested by Ben]",
		"Ben: context_suggested context Lost customers [To archive it]", "Ada: content_archived context Lost customers [Suggested by Ben]")
	must(t, api.RestoreContext, &glintv1.RestoreContextRequest{Id: e.Id})
	must(t, api.ArchiveContext, &glintv1.ArchiveContextRequest{Id: e.Id, Reason: "Never used"})
	must(t, api.DeleteContext, &glintv1.DeleteContextRequest{Id: e.Id})
	log.want(t, "Ada: content_restored context Lost customers", "Ada: content_archived context Lost customers", "Ada: content_deleted context Lost customers")

	// Counting a segment's rows runs SQL that someone wrote.
	count := &glintv1.CountSegmentRequest{Segment: &glintv1.ContextSegment{ConnectionId: m.connectionID, Table: "public.orders", Condition: "total > 5"}}
	must(t, api.CountSegment, count)
	if _, err := bens.CountSegment(t.Context(), connect.NewRequest(count)); connect.CodeOf(err) != connect.CodePermissionDenied {
		t.Fatalf("got %v", err)
	}
	got := log.more(t)
	if len(got) != 2 || !strings.HasPrefix(got[0], "Ada: query_run connection Shop worked: ") || !strings.Contains(got[0], "total > 5") ||
		got[1] != "Ben: query_run connection Shop refused: SELECT count(*) FROM public.orders WHERE total > 5" {
		t.Errorf("got %q", got)
	}

	// A metric's queries say which metric they were for.
	revenue := must(t, api.CreateContext, &glintv1.CreateContextRequest{Input: &glintv1.ContextInput{
		Type: glintv1.ContextType_CONTEXT_TYPE_METRIC, Name: "Revenue", Meaning: "What they paid", ConnectionIds: []string{m.connectionID},
		Charts: []*glintv1.ContextChart{{ConnectionId: m.connectionID, Query: "SELECT sum(total) AS total FROM orders", Config: `{"version":1,"type":"table"}`}},
	}}).Entry
	log.more(t)
	must(t, glintv1connect.NewMetricServiceClient(m.person, m.url).RunMetric, &glintv1.RunMetricRequest{Id: revenue.Id})
	if got := log.more(t); len(got) != 1 || !strings.HasPrefix(got[0], "Ada: query_run connection Shop worked for Revenue: ") {
		t.Errorf("got %q", got)
	}
}

// textTargets are the conditions in SQL that a filter can change.
func textTargets(t *testing.T, m *mcpApp, sql string) []string {
	t.Helper()
	found := must(t, glintv1connect.NewFilterServiceClient(m.person, m.url).FindFilters, &glintv1.FindFiltersRequest{ConnectionId: m.connectionID, Query: sql})
	if len(found.Targets) == 0 {
		t.Fatalf("no conditions in %s", sql)
	}
	return []string{found.Targets[0].Target}
}

// Only what a trusted proxy says about where a request came from is believed.
func TestAddressesInTheAuditLog(t *testing.T) {
	local := netip.MustParsePrefix("127.0.0.0/8")
	for _, test := range []struct {
		name    string
		proxies []netip.Prefix
		headers []string
		want    string
	}{
		{"no proxy", nil, nil, "127.0.0.1"},
		{"a forged header", nil, []string{"203.0.113.9"}, "127.0.0.1"},
		{"a proxy", []netip.Prefix{local}, []string{"203.0.113.9"}, "203.0.113.9"},
		{"a forged header through a proxy", []netip.Prefix{local}, []string{"198.51.100.1, 203.0.113.9"}, "203.0.113.9"},
		{"a forged header of its own", []netip.Prefix{local}, []string{"198.51.100.1", "203.0.113.9"}, "203.0.113.9"},
		{"two proxies", []netip.Prefix{local, netip.MustParsePrefix("10.0.0.0/8")}, []string{"203.0.113.9, 10.1.2.3"}, "203.0.113.9"},
		{"nonsense", []netip.Prefix{local}, []string{"<script>"}, "127.0.0.1"},
	} {
		var got audit.Origin
		srv := httptest.NewUnstartedServer(nil)
		srv.Config.Handler = server.New("", http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) { got = audit.OriginOf(r.Context()) }), test.proxies...).Handler
		srv.Start()
		req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, srv.URL, nil)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("User-Agent", "A browser")
		for _, h := range test.headers {
			req.Header.Add("X-Forwarded-For", h)
		}
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		srv.Close()
		if got.IP != test.want || got.Browser != "A browser" {
			t.Errorf("%s: got %s from %q, want %s", test.name, got.IP, got.Browser, test.want)
		}
	}
}

// A change and its entry are saved together, or not at all.
func TestAChangeNeedsItsEntry(t *testing.T) {
	m := newMCPApp(t)
	m.exec(t, `ALTER TABLE audit_events ADD CONSTRAINT full_disk CHECK (created_at IS NULL) NOT VALID`)
	folderAPI := glintv1connect.NewFolderServiceClient(m.person, m.url)
	before := m.count(t, "folders")
	if _, err := folderAPI.CreateFolder(t.Context(), connect.NewRequest(&glintv1.CreateFolderRequest{Name: "Money"})); err == nil {
		t.Error("made a folder that couldn't be recorded")
	}
	if n := m.count(t, "folders"); n != before {
		t.Errorf("there are %d folders, want %d", n, before)
	}
}

// Opening things and running queries never wait for the audit log, even while
// nothing can be saved in it. What they did is saved once it can.
func TestTheAuditLogHoldsNothingUp(t *testing.T) {
	m := newMCPApp(t)
	folder := must(t, glintv1connect.NewFolderServiceClient(m.person, m.url).CreateFolder, &glintv1.CreateFolderRequest{Name: "Money"}).Folder.Id
	const table = `{"version":1,"type":"table"}`
	charts := glintv1connect.NewChartServiceClient(m.person, m.url)
	chart := must(t, charts.CreateChart, &glintv1.CreateChartRequest{
		FolderId: folder, Input: &glintv1.ChartInput{Name: "Orders", ConnectionId: m.connectionID, Query: "SELECT 1", Config: table},
	}).Chart
	dashboards := glintv1connect.NewDashboardServiceClient(m.person, m.url)
	d := must(t, dashboards.CreateDashboard, &glintv1.CreateDashboardRequest{FolderId: folder, Input: &glintv1.DashboardInput{Name: "Shop", Charts: []*glintv1.DashboardChart{
		{Title: "One", ConnectionId: m.connectionID, Query: "SELECT 2", Config: table, Place: &glintv1.GridPlace{Width: 16, Height: 8}},
	}}}).Dashboard
	m.exec(t, `UPDATE settings SET audit_queries = true`)
	m.exec(t, `DELETE FROM audit_events`)
	log := m.follow(map[string]bool{})

	busy, err := m.pool.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer busy.Rollback(context.Background())
	if _, err := busy.Exec(t.Context(), `LOCK TABLE audit_events, audit_queries, audit_sql IN ACCESS EXCLUSIVE MODE`); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	for name, call := range map[string]func() error{
		"opening a folder": func() error {
			_, err := charts.ListCharts(ctx, connect.NewRequest(&glintv1.ListChartsRequest{FolderId: folder}))
			return err
		},
		"opening a chart": func() error {
			_, err := charts.GetChart(ctx, connect.NewRequest(&glintv1.GetChartRequest{Id: chart.Id}))
			return err
		},
		"running a chart": func() error {
			_, err := charts.RunChart(ctx, connect.NewRequest(&glintv1.RunChartRequest{ChartId: chart.Id}))
			return err
		},
		"opening a dashboard": func() error {
			_, err := dashboards.GetDashboard(ctx, connect.NewRequest(&glintv1.GetDashboardRequest{Id: d.Id}))
			return err
		},
		"running its chart": func() error {
			_, err := dashboards.RunDashboardChart(ctx, connect.NewRequest(&glintv1.RunDashboardChartRequest{DashboardId: d.Id, ChartId: d.Charts[0].Id}))
			return err
		},
		"running a query": func() error {
			_, err := glintv1connect.NewQueryServiceClient(m.person, m.url).RunQuery(ctx, connect.NewRequest(&glintv1.RunQueryRequest{ConnectionId: m.connectionID, Query: "SELECT 3"}))
			return err
		},
	} {
		if err := call(); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
	}
	if err := busy.Rollback(t.Context()); err != nil {
		t.Fatal(err)
	}
	got := log.more(t)
	slices.Sort(got)
	for i := range got {
		_, got[i], _ = strings.Cut(got[i], ": ")
	}
	if want := []string{
		"content_opened chart Orders", "content_opened dashboard Shop", "content_opened folder Money",
		"query_run connection Shop [One] worked for Shop: SELECT 2", "query_run connection Shop worked for Orders: SELECT 1", "query_run connection Shop worked: SELECT 3",
	}; !slices.Equal(got, want) {
		t.Errorf("recorded:\n  %s\nwant:\n  %s", strings.Join(got, "\n  "), strings.Join(want, "\n  "))
	}
}

// Where an app's request came from is recorded with its name.
func TestAIAppsOriginsAreRecorded(t *testing.T) {
	m := newMCPApp(t)
	ai := m.connectAI(t, "read change")
	ask(t, ai, "create_folder", map[string]any{"name": "Money"})
	var app, ip, browser string
	if err := m.pool.QueryRow(t.Context(), `SELECT app, ip, browser FROM audit_events WHERE action = 'content_created'`).Scan(&app, &ip, &browser); err != nil {
		t.Fatal(err)
	}
	if app == "" || ip != "127.0.0.1" || browser == "" {
		t.Errorf("got %q from %q with %q", app, ip, browser)
	}
}
