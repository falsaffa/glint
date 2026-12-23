package server_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"testing"

	"connectrpc.com/connect"
	"github.com/jackc/pgx/v5"
	"google.golang.org/protobuf/encoding/protojson"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/gen/glint/v1/glintv1connect"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/idp"
)

// scimToken sets up SCIM for a provider, as an Admin would.
func (a *app) scimToken(t *testing.T, provider string) string {
	t.Helper()
	token, _, err := a.providers.SetUpSCIM(t.Context(), provider, idp.SCIMOptions{Role: auth.RoleViewer})
	if err != nil {
		t.Fatal(err)
	}
	return token
}

// scim sends a SCIM request as a provider would, and returns its status and body.
func (a *app) scim(t *testing.T, token, method, path string, body any) (int, map[string]any) {
	t.Helper()
	var data []byte
	if body != nil {
		var err error
		if data, err = json.Marshal(body); err != nil {
			t.Fatal(err)
		}
	}
	req, err := http.NewRequestWithContext(t.Context(), method, a.url+"/scim/v2"+path, bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	req.Header.Set("Content-Type", "application/scim+json")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var out map[string]any
	json.NewDecoder(res.Body).Decode(&out)
	return res.StatusCode, out
}

// join invites someone and has them join with the provider, in a browser of their own.
func (a *app) join(t *testing.T, name, email, role string) (*http.Client, string) {
	t.Helper()
	token := strings.ToLower(name) + "-link"
	a.invite(t, token, name, email, role)
	a.provider.subject, a.provider.email = "subject-"+strings.ToLower(name), email
	client := browser(t)
	res, err := client.Get(a.url + "/auth/oidc/acme/login?invite=" + url.QueryEscape(token))
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	user, err := a.currentUser(t, client)
	if err != nil {
		t.Fatalf("%s didn't join: %v", name, err)
	}
	return client, user.Id
}

// signsIn reports whether the provider's current person can sign in.
func (a *app) signsIn(t *testing.T) bool {
	t.Helper()
	end := a.signIn(t, browser(t))
	return end.Query().Get("sign_in_error") == ""
}

func filter(attribute, value string) string {
	return "/Users?" + url.Values{"filter": {attribute + ` eq "` + value + `"`}, "startIndex": {"1"}, "count": {"100"}}.Encode()
}

func TestSCIMNeedsItsToken(t *testing.T) {
	a := newApp(t)
	admin := browser(t)
	a.signIn(t, admin)
	old := a.scimToken(t, "acme")
	token := a.scimToken(t, "acme")

	for name, try := range map[string]string{"none": "", "made up": "glint_scim_madeup", "replaced": old} {
		t.Run(name, func(t *testing.T) {
			if status, _ := a.scim(t, try, "GET", "/Users", nil); status != http.StatusUnauthorized {
				t.Fatalf("got %d", status)
			}
		})
	}
	// A session isn't enough.
	req, _ := http.NewRequest("GET", a.url+"/scim/v2/Users", nil)
	if res, err := admin.Do(req); err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("with a session: %v %v", res.StatusCode, err)
	}

	if status, body := a.scim(t, token, "GET", "/ServiceProviderConfig", nil); status != http.StatusOK || body["patch"].(map[string]any)["supported"] != true {
		t.Fatalf("config: %d %v", status, body)
	}
	if status, _ := a.scim(t, token, "GET", "/Users", nil); status != http.StatusOK {
		t.Fatalf("with the token: %d", status)
	}
	if _, err := a.providers.TurnOffSCIM(t.Context(), "acme"); err != nil {
		t.Fatal(err)
	}
	if status, _ := a.scim(t, token, "GET", "/Users", nil); status != http.StatusUnauthorized {
		t.Fatalf("turned off: %d", status)
	}
}

// Okta checks for someone by userName, adds them, and deactivates them with a
// PATCH that has no path. See Okta's "SCIM 2.0 protocol reference".
func TestOktaDeprovisionsSomeone(t *testing.T) {
	a := newApp(t)
	a.signIn(t, browser(t))
	vic, vicID := a.join(t, "Vic", "vic@example.com", "editor")
	token := a.scimToken(t, "acme")

	if _, body := a.scim(t, token, "GET", filter("userName", "vic@example.com"), nil); body["totalResults"] != 0.0 {
		t.Fatalf("before Okta adds Vic, it found %v", body)
	}
	status, body := a.scim(t, token, "POST", "/Users", map[string]any{
		"schemas":     []string{"urn:ietf:params:scim:schemas:core:2.0:User"},
		"userName":    "vic@example.com",
		"name":        map[string]any{"givenName": "Victoria", "familyName": "Vale"},
		"emails":      []map[string]any{{"primary": true, "value": "vic@example.com", "type": "work"}},
		"displayName": "Victoria Vale",
		"locale":      "en-US",
		"externalId":  "00u1abcd",
		"groups":      []any{},
		"password":    "never-kept",
		"active":      true,
	})
	if status != http.StatusCreated || body["id"] != vicID || body["active"] != true {
		t.Fatalf("adding: %d %v", status, body)
	}
	// Linking someone who already uses Glint changes nothing about them.
	if body["displayName"] != "Tess Ting" {
		t.Fatalf("the name changed to %v", body["displayName"])
	}
	if _, body := a.scim(t, token, "GET", filter("userName", "VIC@example.com"), nil); body["totalResults"] != 1.0 {
		t.Fatalf("after, it found %v", body)
	}
	if status, _ := a.scim(t, token, "POST", "/Users", map[string]any{"userName": "vic@example.com"}); status != http.StatusConflict {
		t.Fatalf("adding Vic twice: %d", status)
	}

	// Unassigned in Okta, Vic is signed out at once, and can't sign in.
	deactivate := map[string]any{
		"schemas":    []string{"urn:ietf:params:scim:api:messages:2.0:PatchOp"},
		"Operations": []map[string]any{{"op": "replace", "value": map[string]any{"active": false}}},
	}
	if status, body := a.scim(t, token, "PATCH", "/Users/"+vicID, deactivate); status != http.StatusOK || body["active"] != false {
		t.Fatalf("deactivating: %d %v", status, body)
	}
	if _, err := a.currentUser(t, vic); connect.CodeOf(err) != connect.CodeUnauthenticated {
		t.Fatalf("Vic's session still works: %v", err)
	}
	if a.signsIn(t) {
		t.Fatal("Vic signed in")
	}

	// Assigned again, Vic is back.
	deactivate["Operations"] = []map[string]any{{"op": "replace", "value": map[string]any{"active": true}}}
	if status, body := a.scim(t, token, "PATCH", "/Users/"+vicID, deactivate); status != http.StatusOK || body["active"] != true {
		t.Fatalf("reactivating: %d %v", status, body)
	}
	if !a.signsIn(t) {
		t.Fatal("Vic couldn't sign in again")
	}
}

// Microsoft Entra filters by externalId too, sends "False" as a string, uses
// paths, and deletes people. See "Tutorial: Develop and plan provisioning for a
// SCIM endpoint in Microsoft Entra ID".
func TestEntraDeprovisionsSomeone(t *testing.T) {
	a := newApp(t)
	a.signIn(t, browser(t))
	_, vicID := a.join(t, "Vic", "vic@example.com", "editor")
	token := a.scimToken(t, "acme")

	status, _ := a.scim(t, token, "POST", "/Users", map[string]any{
		"schemas":    []string{"urn:ietf:params:scim:schemas:core:2.0:User", "urn:ietf:params:scim:schemas:extension:enterprise:2.0:User"},
		"externalId": "vic",
		"userName":   "vic@example.com",
		"active":     "True",
		"emails":     []map[string]any{{"primary": true, "type": "work", "value": "vic@example.com"}},
		"name":       map[string]any{"formatted": "Vic Vale", "familyName": "Vale", "givenName": "Vic"},
		"title":      "Analyst",
	})
	if status != http.StatusCreated {
		t.Fatalf("adding: %d", status)
	}
	if _, body := a.scim(t, token, "GET", filter("externalId", "vic"), nil); body["totalResults"] != 1.0 {
		t.Fatalf("by externalId, found %v", body)
	}

	// A new name and email, and attributes Glint doesn't keep, which it ignores.
	status, body := a.scim(t, token, "PATCH", "/Users/"+vicID, map[string]any{
		"schemas": []string{"urn:ietf:params:scim:api:messages:2.0:PatchOp"},
		"Operations": []map[string]any{
			{"op": "Replace", "path": "name.givenName", "value": "Victoria"},
			{"op": "Replace", "path": `emails[type eq "work"].value`, "value": "victoria@example.com"},
			{"op": "Add", "path": "title", "value": "Lead"},
		},
	})
	if status != http.StatusOK || body["userName"] != "victoria@example.com" || body["displayName"] != "Victoria Ting" {
		t.Fatalf("changing: %d %v", status, body)
	}

	status, body = a.scim(t, token, "PATCH", "/Users/"+vicID, map[string]any{
		"schemas":    []string{"urn:ietf:params:scim:api:messages:2.0:PatchOp"},
		"Operations": []map[string]any{{"op": "Replace", "path": "active", "value": "False"}},
	})
	if status != http.StatusOK || body["active"] != false {
		t.Fatalf("deactivating: %d %v", status, body)
	}

	// Deleted, Vic stays deactivated, and the provider no longer sees them.
	if status, _ := a.scim(t, token, "DELETE", "/Users/"+vicID, nil); status != http.StatusNoContent {
		t.Fatalf("deleting: %d", status)
	}
	if status, _ := a.scim(t, token, "GET", "/Users/"+vicID, nil); status != http.StatusNotFound {
		t.Fatalf("after deleting: %d", status)
	}
	if a.count(t, "users") != 2 {
		t.Fatal("Vic's account was deleted")
	}
	var deactivated bool
	if err := a.pool.QueryRow(t.Context(), `SELECT deactivated_at IS NOT NULL FROM users WHERE id = $1`, vicID).Scan(&deactivated); err != nil || !deactivated {
		t.Fatalf("deactivated: %v, %v", deactivated, err)
	}
}

func TestSCIMLeavesAnAdminsDeactivatingAlone(t *testing.T) {
	a := newApp(t)
	admin := browser(t)
	a.signIn(t, admin)
	_, vicID := a.join(t, "Vic", "vic@example.com", "editor")
	token := a.scimToken(t, "acme")
	if status, _ := a.scim(t, token, "POST", "/Users", map[string]any{"userName": "vic@example.com", "active": true}); status != http.StatusCreated {
		t.Fatalf("adding: %d", status)
	}
	users := glintv1connect.NewSettingsServiceClient(admin, a.url)
	if _, err := users.DeactivateUser(t.Context(), connect.NewRequest(&glintv1.DeactivateUserRequest{Id: vicID})); err != nil {
		t.Fatal(err)
	}
	active := func(on bool) map[string]any {
		return map[string]any{"Operations": []map[string]any{{"op": "replace", "path": "active", "value": on}}}
	}
	if _, body := a.scim(t, token, "PATCH", "/Users/"+vicID, active(true)); body["active"] != false {
		t.Fatalf("SCIM undid an Admin: %v", body)
	}

	// Once an Admin reactivates someone SCIM deactivated, it's theirs again too.
	if _, err := users.ReactivateUser(t.Context(), connect.NewRequest(&glintv1.ReactivateUserRequest{Id: vicID})); err != nil {
		t.Fatal(err)
	}
	a.scim(t, token, "PATCH", "/Users/"+vicID, active(false))
	if _, err := users.ReactivateUser(t.Context(), connect.NewRequest(&glintv1.ReactivateUserRequest{Id: vicID})); err != nil {
		t.Fatal(err)
	}
	if _, err := users.DeactivateUser(t.Context(), connect.NewRequest(&glintv1.DeactivateUserRequest{Id: vicID})); err != nil {
		t.Fatal(err)
	}
	if _, body := a.scim(t, token, "PATCH", "/Users/"+vicID, active(true)); body["active"] != false {
		t.Fatalf("SCIM undid an Admin after reactivating: %v", body)
	}
}

func TestSCIMSeesOnlyThePeopleItManages(t *testing.T) {
	a := newApp(t)
	a.signIn(t, browser(t))
	_, vicID := a.join(t, "Vic", "vic@example.com", "editor")
	_, benID := a.join(t, "Ben", "ben@example.com", "viewer")
	token := a.scimToken(t, "acme")
	if status, _ := a.scim(t, token, "POST", "/Users", map[string]any{"userName": "vic@example.com"}); status != http.StatusCreated {
		t.Fatalf("adding: %d", status)
	}

	if _, body := a.scim(t, token, "GET", "/Users", nil); body["totalResults"] != 1.0 {
		t.Fatalf("listed %v", body)
	}
	if status, _ := a.scim(t, token, "GET", "/Users/"+benID, nil); status != http.StatusNotFound {
		t.Fatalf("reading Ben: %d", status)
	}
	deactivate := map[string]any{"Operations": []map[string]any{{"op": "replace", "path": "active", "value": false}}}
	if status, _ := a.scim(t, token, "PATCH", "/Users/"+benID, deactivate); status != http.StatusNotFound {
		t.Fatalf("deactivating Ben: %d", status)
	}
	if status, _ := a.scim(t, token, "DELETE", "/Users/not-an-id", nil); status != http.StatusNotFound {
		t.Fatalf("deleting a made-up ID: %d", status)
	}
	// Without an account, no one is added yet.
	if status, body := a.scim(t, token, "POST", "/Users", map[string]any{"userName": "new@example.com"}); status != http.StatusForbidden || !strings.Contains(body["detail"].(string), "Invite them") {
		t.Fatalf("adding someone new: %d %v", status, body)
	}

	// Another provider sees none of them.
	other := newFakeProvider(t)
	if _, err := a.providers.Create(t.Context(), idp.Provider{ID: "beta", Name: "Beta", Issuer: other.url, ClientID: "glint"}, "secret", ""); err != nil {
		t.Fatal(err)
	}
	beta := a.scimToken(t, "beta")
	if status, _ := a.scim(t, beta, "GET", "/Users/"+vicID, nil); status != http.StatusNotFound {
		t.Fatalf("another provider read Vic: %d", status)
	}
	if status, _ := a.scim(t, beta, "PATCH", "/Users/"+vicID, deactivate); status != http.StatusNotFound {
		t.Fatalf("another provider deactivated Vic: %d", status)
	}
}

func TestSCIMCantDeactivateTheLastAdmin(t *testing.T) {
	a := newApp(t)
	admin := browser(t)
	a.signIn(t, admin)
	me, err := a.currentUser(t, admin)
	if err != nil {
		t.Fatal(err)
	}
	token := a.scimToken(t, "acme")
	if status, _ := a.scim(t, token, "POST", "/Users", map[string]any{"userName": "tess@example.com"}); status != http.StatusCreated {
		t.Fatalf("adding: %d", status)
	}
	deactivate := map[string]any{"Operations": []map[string]any{{"op": "replace", "path": "active", "value": false}}}
	if status, _ := a.scim(t, token, "PATCH", "/Users/"+me.Id, deactivate); status != http.StatusBadRequest {
		t.Fatalf("deactivating the last Admin: %d", status)
	}
	if _, err := a.currentUser(t, admin); err != nil {
		t.Fatalf("the last Admin was signed out: %v", err)
	}
	if status, _ := a.scim(t, token, "DELETE", "/Users/"+me.Id, nil); status != http.StatusBadRequest {
		t.Fatalf("deleting the last Admin: %d", status)
	}

	// Settings › Sign-in says why, until SCIM next changes someone.
	providers := glintv1connect.NewIdentityProviderServiceClient(admin, a.url)
	problem := func() string {
		res, err := providers.ListIdentityProviders(t.Context(), connect.NewRequest(&glintv1.ListIdentityProvidersRequest{}))
		if err != nil {
			t.Fatal(err)
		}
		return res.Msg.Providers[0].ScimProblem
	}
	if !strings.Contains(problem(), "last active Admin") {
		t.Fatalf("problem: %q", problem())
	}
	a.scim(t, token, "PATCH", "/Users/"+me.Id, map[string]any{"Operations": []map[string]any{{"op": "replace", "path": "displayName", "value": "Tess T."}}})
	if problem() != "" {
		t.Fatalf("problem stayed: %q", problem())
	}
}

func TestAdminsSetUpSCIM(t *testing.T) {
	a := newApp(t)
	admin := browser(t)
	a.signIn(t, admin)
	providers := glintv1connect.NewIdentityProviderServiceClient(admin, a.url)
	res, err := providers.SetUpScim(t.Context(), connect.NewRequest(&glintv1.SetUpScimRequest{Id: "acme"}))
	if err != nil {
		t.Fatal(err)
	}
	token := res.Msg.Token
	if !strings.HasPrefix(token, "glint_scim_") || res.Msg.ScimUrl != a.url+"/scim/v2" || !res.Msg.Provider.ScimEnabled {
		t.Fatalf("got %v", res.Msg)
	}
	if status, _ := a.scim(t, token, "GET", "/Users", nil); status != http.StatusOK {
		t.Fatalf("with the token: %d", status)
	}
	// The token is never shown again.
	list, err := providers.ListIdentityProviders(t.Context(), connect.NewRequest(&glintv1.ListIdentityProvidersRequest{}))
	if err != nil {
		t.Fatal(err)
	}
	if data, _ := protojson.Marshal(list.Msg); strings.Contains(string(data), token) || strings.Contains(string(data), "glint_scim_") {
		t.Fatalf("the list has the token: %s", data)
	}
	if _, err := providers.TurnOffScim(t.Context(), connect.NewRequest(&glintv1.TurnOffScimRequest{Id: "acme"})); err != nil {
		t.Fatal(err)
	}
	if status, _ := a.scim(t, token, "GET", "/Users", nil); status != http.StatusUnauthorized {
		t.Fatalf("turned off: %d", status)
	}
}

func TestAProviderAddsPeopleOnlyIfAllowed(t *testing.T) {
	a := newApp(t)
	admin := browser(t)
	a.signIn(t, admin)
	providers := glintv1connect.NewIdentityProviderServiceClient(admin, a.url)
	res, err := providers.SetUpScim(t.Context(), connect.NewRequest(&glintv1.SetUpScimRequest{Id: "acme"}))
	if err != nil {
		t.Fatal(err)
	}
	token := res.Msg.Token
	if res.Msg.Provider.ScimAddsPeople || res.Msg.Provider.ScimRole != glintv1.Role_ROLE_VIEWER {
		t.Fatalf("by default, it adds people: %v", res.Msg.Provider)
	}
	dana := map[string]any{
		"userName": "dana@example.com", "externalId": "subject-dana", "active": true,
		"name": map[string]any{"givenName": "Dana", "familyName": "Dee"},
	}
	if status, _ := a.scim(t, token, "POST", "/Users", dana); status != http.StatusForbidden {
		t.Fatalf("adding Dana without leave: %d", status)
	}
	if a.count(t, "users") != 1 {
		t.Fatal("an account was made")
	}

	// Admins are made only by Admins.
	_, err = providers.UpdateScim(t.Context(), connect.NewRequest(&glintv1.UpdateScimRequest{Id: "acme", AddsPeople: true, Role: glintv1.Role_ROLE_ADMIN}))
	if connect.CodeOf(err) != connect.CodeInvalidArgument {
		t.Fatalf("adding Admins: %v", err)
	}
	up, err := providers.UpdateScim(t.Context(), connect.NewRequest(&glintv1.UpdateScimRequest{Id: "acme", AddsPeople: true, Role: glintv1.Role_ROLE_EDITOR}))
	if err != nil || !up.Msg.Provider.ScimAddsPeople || up.Msg.Provider.ScimRole != glintv1.Role_ROLE_EDITOR {
		t.Fatalf("letting it add Editors: %v %v", up, err)
	}
	// A new token keeps what it may do.
	again, err := providers.SetUpScim(t.Context(), connect.NewRequest(&glintv1.SetUpScimRequest{Id: "acme"}))
	if err != nil || !again.Msg.Provider.ScimAddsPeople || again.Msg.Provider.ScimRole != glintv1.Role_ROLE_EDITOR {
		t.Fatalf("a new token: %v %v", again, err)
	}
	token = again.Msg.Token

	status, body := a.scim(t, token, "POST", "/Users", dana)
	if status != http.StatusCreated || body["displayName"] != "Dana Dee" || body["active"] != true {
		t.Fatalf("adding Dana: %d %v", status, body)
	}
	danaID := body["id"].(string)
	var role string
	if err := a.pool.QueryRow(t.Context(), `SELECT role FROM users WHERE id = $1`, danaID).Scan(&role); err != nil || role != "editor" {
		t.Fatalf("Dana is %q: %v", role, err)
	}

	// Dana signs in with no invitation, matched by the subject the provider gave as her externalId.
	a.provider.subject, a.provider.email = "subject-dana", "dana.dee@elsewhere.example.com"
	dana2 := browser(t)
	a.signIn(t, dana2)
	me, err := a.currentUser(t, dana2)
	if err != nil || me.Id != danaID {
		t.Fatalf("Dana signed in as %v: %v", me, err)
	}

	// Without an externalId, the email matches, but only when it's verified.
	if status, body = a.scim(t, token, "POST", "/Users", map[string]any{"userName": "eve@example.com"}); status != http.StatusCreated || body["displayName"] != "eve" {
		t.Fatalf("adding Eve: %d %v", status, body)
	}
	a.provider.subject, a.provider.email, a.provider.unverified = "subject-eve", "eve@example.com", true
	if a.signsIn(t) {
		t.Fatal("an unverified email matched")
	}
	a.provider.unverified = false
	eve := browser(t)
	a.signIn(t, eve)
	if me, err := a.currentUser(t, eve); err != nil || me.Email != "eve@example.com" {
		t.Fatalf("Eve signed in as %v: %v", me, err)
	}

	// Someone SCIM only linked joined some other way, so their email isn't a way in.
	if _, err := auth.NewStore(a.pool).AddUser(t.Context(), auth.Identity{Issuer: "https://other.example.com", Subject: "fay", Email: "fay@example.com", Name: "Fay"}, auth.RoleViewer); err != nil {
		t.Fatal(err)
	}
	if status, _ := a.scim(t, token, "POST", "/Users", map[string]any{"userName": "fay@example.com"}); status != http.StatusCreated {
		t.Fatalf("linking Fay: %d", status)
	}
	a.provider.subject, a.provider.email = "subject-fay", "fay@example.com"
	if a.signsIn(t) {
		t.Fatal("Fay's email signed her in")
	}
	if a.count(t, "users") != 4 {
		t.Fatalf("%d accounts", a.count(t, "users"))
	}
}

func TestSomeoneSCIMDeactivatedBeforeSigningInCant(t *testing.T) {
	a := newApp(t)
	a.signIn(t, browser(t))
	token, _, err := a.providers.SetUpSCIM(t.Context(), "acme", idp.SCIMOptions{AddsPeople: true, Role: auth.RoleViewer})
	if err != nil {
		t.Fatal(err)
	}
	status, body := a.scim(t, token, "POST", "/Users", map[string]any{"userName": "gus@example.com", "externalId": "subject-gus", "active": false})
	if status != http.StatusCreated || body["active"] != false {
		t.Fatalf("adding Gus deactivated: %d %v", status, body)
	}
	a.provider.subject, a.provider.email = "subject-gus", "gus@example.com"
	if a.signsIn(t) {
		t.Fatal("Gus signed in")
	}
	if a.count(t, "identities") != 1 {
		t.Fatal("Gus kept an identity")
	}
}

func TestAdminsHearWhatAProviderChanged(t *testing.T) {
	a := newApp(t)
	a.signIn(t, browser(t))
	token, _, err := a.providers.SetUpSCIM(t.Context(), "acme", idp.SCIMOptions{AddsPeople: true, Role: auth.RoleViewer})
	if err != nil {
		t.Fatal(err)
	}
	status, body := a.scim(t, token, "POST", "/Users", map[string]any{"userName": "dana@example.com", "displayName": "Dana Dee", "active": true})
	if status != http.StatusCreated {
		t.Fatalf("adding Dana: %d %v", status, body)
	}
	id := body["id"].(string)
	for _, active := range []bool{false, false, true} {
		patch := map[string]any{"Operations": []map[string]any{{"op": "replace", "path": "active", "value": active}}}
		if status, body := a.scim(t, token, "PATCH", "/Users/"+id, patch); status != http.StatusOK {
			t.Fatalf("active %v: %d %v", active, status, body)
		}
	}
	rows, err := a.pool.Query(t.Context(), `SELECT title || ' | ' || detail FROM notifications WHERE target_id = $1 ORDER BY id`, id)
	if err != nil {
		t.Fatal(err)
	}
	got, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	var provider string
	if err := a.pool.QueryRow(t.Context(), `SELECT name FROM identity_providers WHERE id = 'acme'`).Scan(&provider); err != nil {
		t.Fatal(err)
	}
	want := []string{
		provider + " added Dana Dee to Glint | As a Viewer",
		provider + " deactivated Dana Dee | Signed out everywhere, and can't sign in",
		provider + " reactivated Dana Dee | Can sign in again, as a Viewer",
	}
	if !slices.Equal(got, want) {
		t.Fatalf("got %q\nwant %q", got, want)
	}
}
