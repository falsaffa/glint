package server_test

import (
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"testing"

	"connectrpc.com/connect"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/gen/glint/v1/glintv1connect"
	"github.com/falsaffa/glint/backend/internal/appauth"
)

func TestApprovingAnApp(t *testing.T) {
	m := newMCPApp(t)
	apps := glintv1connect.NewAppServiceClient(m.person, m.url)
	describe := func(r *glintv1.AuthorizationRequest) (*glintv1.DescribeAuthorizationResponse, error) {
		res, err := apps.DescribeAuthorization(t.Context(), connect.NewRequest(&glintv1.DescribeAuthorizationRequest{Request: r}))
		if err != nil {
			return nil, err
		}
		return res.Msg, nil
	}

	request, _ := localRequest("read change")
	got, err := describe(request)
	if err != nil || got.AppName != "Local AI app" || got.AppAddress != "this computer" || !got.AsksToChange {
		t.Fatalf("got %v, %v", got, err)
	}
	reader, _ := localRequest("read")
	if got, err := describe(reader); err != nil || got.AsksToChange {
		t.Fatalf("a read-only request: %v, %v", got, err)
	}

	// Until the app and where it goes back to are known, nothing is sent to it.
	refused := map[string]struct {
		change func(*glintv1.AuthorizationRequest)
		code   connect.Code
	}{
		"an app not on the allowlist": {func(r *glintv1.AuthorizationRequest) { r.ClientId = "https://ai.example/client.json" }, connect.CodePermissionDenied},
		"an unknown app":              {func(r *glintv1.AuthorizationRequest) { r.ClientId = "someone" }, connect.CodeInvalidArgument},
		"going back elsewhere":        {func(r *glintv1.AuthorizationRequest) { r.RedirectUri = "https://evil.example/callback" }, connect.CodeInvalidArgument},
		"going back to a lookalike":   {func(r *glintv1.AuthorizationRequest) { r.RedirectUri = "http://localhost.evil.example/callback" }, connect.CodeInvalidArgument},
		"without PKCE":                {func(r *glintv1.AuthorizationRequest) { r.CodeChallenge = "" }, connect.CodeInvalidArgument},
		"with plain PKCE":             {func(r *glintv1.AuthorizationRequest) { r.CodeChallengeMethod = "plain" }, connect.CodeInvalidArgument},
		"for a token directly":        {func(r *glintv1.AuthorizationRequest) { r.ResponseType = "token" }, connect.CodeInvalidArgument},
		"for another server":          {func(r *glintv1.AuthorizationRequest) { r.Resource = "https://other.example/mcp" }, connect.CodeInvalidArgument},
	}
	for name, tt := range refused {
		r, _ := localRequest("read change")
		tt.change(r)
		if _, err := describe(r); connect.CodeOf(err) != tt.code {
			t.Errorf("%s: %v", name, err)
		}
		if _, err := m.approve(t, m.person, r, true); connect.CodeOf(err) != tt.code {
			t.Errorf("approving %s: %v", name, err)
		}
	}
	for _, uri := range []string{"http://localhost/callback", "http://[::1]:5000/x", "cursor://anysphere.cursor-mcp/oauth/callback"} {
		r, _ := localRequest("read")
		r.RedirectUri = uri
		if _, err := describe(r); err != nil {
			t.Errorf("%s: %v", uri, err)
		}
	}
	if _, err := glintv1connect.NewAppServiceClient(http.DefaultClient, m.url).DescribeAuthorization(t.Context(),
		connect.NewRequest(&glintv1.DescribeAuthorizationRequest{Request: request})); connect.CodeOf(err) != connect.CodeUnauthenticated {
		t.Errorf("without a session: %v", err)
	}

	// Don't allow goes back to the app with a refusal.
	back, err := m.approve(t, m.person, request, false)
	if err != nil {
		t.Fatal(err)
	}
	q := back.Query()
	if back.Host != "127.0.0.1:4100" || q.Get("error") != "access_denied" || q.Get("state") != "the-state" || q.Get("iss") != m.url || q.Has("code") {
		t.Fatalf("went to %s", back)
	}
	if n := m.count(t, "app_grants"); n != 0 {
		t.Fatalf("%d grants", n)
	}

	// Unticking Make changes leaves the app only reading.
	res, err := apps.Authorize(t.Context(), connect.NewRequest(&glintv1.AuthorizeRequest{Request: request, Allow: true, Change: false}))
	if err != nil {
		t.Fatal(err)
	}
	back, _ = url.Parse(res.Msg.RedirectUrl)
	status, got2 := m.redeem(t, url.Values{
		"grant_type": {"authorization_code"}, "code": {back.Query().Get("code")}, "client_id": {appauth.LocalClientID},
		"redirect_uri": {request.RedirectUri}, "code_verifier": {"wrong"},
	})
	if status != http.StatusBadRequest || got2.Error != "invalid_grant" {
		t.Fatalf("a wrong verifier: %d %+v", status, got2)
	}

	// With AI apps off, nothing can be approved.
	m.exec(t, `UPDATE settings SET mcp_enabled = false`)
	if _, err := describe(request); connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Errorf("while off: %v", err)
	}
}

func TestCodesAndRefreshTokensWorkOnce(t *testing.T) {
	m := newMCPApp(t)
	request, verifier := localRequest("read")
	back, err := m.approve(t, m.person, request, true)
	if err != nil {
		t.Fatal(err)
	}
	form := url.Values{
		"grant_type": {"authorization_code"}, "code": {back.Query().Get("code")}, "client_id": {appauth.LocalClientID},
		"redirect_uri": {request.RedirectUri}, "code_verifier": {verifier},
	}
	with := func(name, value string) url.Values {
		changed := url.Values{}
		for k, v := range form {
			changed[k] = v
		}
		changed.Set(name, value)
		return changed
	}
	for name, f := range map[string]url.Values{
		"another app":          with("client_id", "https://claude.ai/oauth/client.json"),
		"another destination":  with("redirect_uri", "http://127.0.0.1:4101/callback"),
		"another verifier":     with("code_verifier", "x"+verifier[1:]),
		"a made-up code":       with("code", "made-up"),
		"for another server":   with("resource", "https://other.example/mcp"),
		"an unknown grant":     with("grant_type", "password"),
		"no verifier":          with("code_verifier", ""),
		"a refresh token kind": with("grant_type", "refresh_token"),
	} {
		if status, got := m.redeem(t, f); status != http.StatusBadRequest || got.AccessToken != "" {
			t.Errorf("%s: %d %+v", name, status, got)
		}
	}

	status, first := m.redeem(t, form)
	if status != http.StatusOK || first.Scope != "read" || first.ExpiresIn != 3600 || first.RefreshToken == "" {
		t.Fatalf("got %d %+v", status, first)
	}
	if got := m.status(t, first.AccessToken); got != http.StatusOK {
		t.Fatalf("its access token: %d", got)
	}
	// A code used twice may have been stolen, so the app's access ends.
	if status, got := m.redeem(t, form); status != http.StatusBadRequest || got.Error != "invalid_grant" {
		t.Fatalf("the code again: %d %+v", status, got)
	}
	if got := m.status(t, first.AccessToken); got != http.StatusUnauthorized {
		t.Fatalf("after the code was used twice: %d", got)
	}

	// A refresh token gives new tokens, and works once.
	tokens := m.getTokens(t, "read change")
	refresh := url.Values{"grant_type": {"refresh_token"}, "refresh_token": {tokens.RefreshToken}, "client_id": {appauth.LocalClientID}}
	status, renewed := m.redeem(t, refresh)
	if status != http.StatusOK || renewed.RefreshToken == tokens.RefreshToken || renewed.Scope != "read change" {
		t.Fatalf("refreshing: %d %+v", status, renewed)
	}
	if got := m.status(t, renewed.AccessToken); got != http.StatusOK {
		t.Fatalf("the new access token: %d", got)
	}
	if status, got := m.redeem(t, refresh); status != http.StatusBadRequest || got.Error != "invalid_grant" {
		t.Fatalf("the old refresh token: %d %+v", status, got)
	}
	if got := m.status(t, renewed.AccessToken); got != http.StatusUnauthorized {
		t.Fatalf("after a refresh token was used twice: %d", got)
	}

	// An expired code, and a deactivated person's refresh token, don't work.
	request, verifier = localRequest("read")
	back, err = m.approve(t, m.person, request, true)
	if err != nil {
		t.Fatal(err)
	}
	m.exec(t, `UPDATE app_tokens SET expires_at = now() WHERE kind = 'code'`)
	if status, _ := m.redeem(t, url.Values{
		"grant_type": {"authorization_code"}, "code": {back.Query().Get("code")}, "client_id": {appauth.LocalClientID},
		"redirect_uri": {request.RedirectUri}, "code_verifier": {verifier},
	}); status != http.StatusBadRequest {
		t.Errorf("an expired code: %d", status)
	}
	tokens = m.getTokens(t, "read")
	m.exec(t, `UPDATE users SET deactivated_at = now()`)
	if status, _ := m.redeem(t, url.Values{"grant_type": {"refresh_token"}, "refresh_token": {tokens.RefreshToken}, "client_id": {appauth.LocalClientID}}); status != http.StatusBadRequest {
		t.Errorf("a deactivated person's refresh token: %d", status)
	}
	if n := m.count(t, "app_tokens WHERE token_hash = sha256('"+tokens.AccessToken+"')"); n != 1 {
		t.Errorf("the token isn't stored as its hash: %d", n)
	}
}

func TestPeopleSeeTheirConnectedApps(t *testing.T) {
	m := newMCPApp(t)
	apps := glintv1connect.NewAppServiceClient(m.person, m.url)
	list := func() []*glintv1.ConnectedApp {
		t.Helper()
		res, err := apps.ListConnectedApps(t.Context(), connect.NewRequest(&glintv1.ListConnectedAppsRequest{}))
		if err != nil {
			t.Fatal(err)
		}
		return res.Msg.Apps
	}
	// An app that was allowed, and never came for its tokens, isn't connected.
	request, _ := localRequest("read")
	if _, err := m.approve(t, m.person, request, true); err != nil {
		t.Fatal(err)
	}
	if got := list(); len(got) != 0 {
		t.Fatalf("got %v", got)
	}

	// An app on someone's computer has the name it gives itself.
	ai := m.connectAI(t, "read")
	ask(t, ai, "list_folders", nil)
	got := list()
	if len(got) != 1 || got[0].Name != "test" || got[0].CanChange || got[0].CanRemember || got[0].LastUsedAt == nil {
		t.Fatalf("got %v", got)
	}
	reads := got[0]
	// Allowing it again is another connection, with what it was allowed.
	changes := m.getTokens(t, "read change")
	got = list()
	if len(got) != 2 || got[0].Id != reads.Id || got[0].CanChange || !got[1].CanChange || got[1].Name != "Local AI app" {
		t.Fatalf("got %v", got)
	}

	// Someone else's app can't be disconnected, and disconnecting one leaves the other.
	if _, err := apps.DisconnectApp(t.Context(), connect.NewRequest(&glintv1.DisconnectAppRequest{Id: "00000000-0000-0000-0000-000000000009"})); connect.CodeOf(err) != connect.CodeNotFound {
		t.Errorf("got %v", err)
	}
	if _, err := apps.DisconnectApp(t.Context(), connect.NewRequest(&glintv1.DisconnectAppRequest{Id: reads.Id})); err != nil {
		t.Fatal(err)
	}
	if n := m.count(t, "app_tokens WHERE grant_id = '"+reads.Id+"'"); n != 0 {
		t.Errorf("%d tokens left", n)
	}
	if status := m.status(t, changes.AccessToken); status != http.StatusOK || len(list()) != 1 {
		t.Errorf("the other got %d, and the list has %v", status, list())
	}

	// One that wasn't used for as long as a refresh token works has ended.
	m.exec(t, `UPDATE app_tokens SET expires_at = now()`)
	if got := list(); len(got) != 0 {
		t.Errorf("got %v", got)
	}
	m.getTokens(t, "read")
	if n := m.count(t, "app_grants"); n != 1 {
		t.Errorf("%d are kept", n)
	}
}

func TestOnlyAppsOnAComputerNameThemselves(t *testing.T) {
	m := newMCPApp(t)
	tokens := m.getTokens(t, "read")
	const other = "app_grants WHERE client_name = "
	for name, want := range map[string]string{
		"Claude Code":            "Claude Code",
		"a\u202eb\n c":           "a b c",
		strings.Repeat("é", 200): strings.Repeat("é", 60),
	} {
		start(t, m, tokens.AccessToken, name)
		if n := m.count(t, other+"'"+want+"'"); n != 1 {
			t.Errorf("%q isn't kept as %q", name, want)
		}
	}
	// Without one, it keeps what it had.
	before := m.count(t, other+"''")
	start(t, m, tokens.AccessToken, " ")
	if n := m.count(t, other+"''"); n != before {
		t.Error("it lost its name")
	}
	m.exec(t, `UPDATE app_grants SET client_id = 'https://claude.ai/oauth/client.json', client_name = 'Claude'`)
	start(t, m, tokens.AccessToken, "Glint")
	if n := m.count(t, other+"'Claude'"); n != 1 {
		t.Error("an app with a metadata document renamed itself")
	}
}

// start has an app say who it is, as it does first.
func start(t *testing.T, m *mcpApp, token, name string) {
	t.Helper()
	params, _ := json.Marshal(name)
	req, _ := http.NewRequestWithContext(t.Context(), "POST", m.mcpURL+"/mcp", strings.NewReader(
		`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":`+string(params)+`,"version":"1"}}}`))
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("starting got %d", res.StatusCode)
	}
}
