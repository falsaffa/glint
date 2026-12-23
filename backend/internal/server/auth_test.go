package server_test

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"connectrpc.com/connect"
	"github.com/coreos/go-oidc/v3/oidc"
	"github.com/coreos/go-oidc/v3/oidc/oidctest"
	"github.com/jackc/pgx/v5/pgxpool"
	"google.golang.org/protobuf/reflect/protoreflect"
	"google.golang.org/protobuf/reflect/protoregistry"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/gen/glint/v1/glintv1connect"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/database"
	"github.com/falsaffa/glint/backend/internal/server"
	"github.com/falsaffa/glint/backend/internal/testdb"
	"github.com/falsaffa/glint/backend/migrations"
)

// fakeProvider approves every sign-in as the same person, and checks the
// client secret, code, and PKCE verifier as a real provider would.
type fakeProvider struct {
	url     string
	email   string
	subject string
	// loginCodes counts visits to the login code page.
	loginCodes int
	// deny makes it refuse access.
	deny bool
	// nonce replaces the requested nonce when set.
	nonce string
	// sign makes a token from claims, as the provider would.
	sign func(claims map[string]any) string
}

func newFakeProvider(t *testing.T) *fakeProvider {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	f := &fakeProvider{email: "tess@example.com", subject: "subject-1"}
	f.sign = func(claims map[string]any) string {
		data, _ := json.Marshal(claims)
		return oidctest.SignIDToken(key, "k", oidc.RS256, string(data))
	}
	keys := &oidctest.Server{PublicKeys: []oidctest.PublicKey{{PublicKey: key.Public(), KeyID: "k", Algorithm: oidc.RS256}}}
	var challenge, nonce string

	mux := http.NewServeMux()
	mux.HandleFunc("/.well-known/openid-configuration", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{
			"issuer": f.url, "authorization_endpoint": f.url + "/authorize", "token_endpoint": f.url + "/token",
			"jwks_uri": f.url + "/keys", "id_token_signing_alg_values_supported": []string{"RS256"},
			"response_types_supported": []string{"code"}, "code_challenge_methods_supported": []string{"S256"},
		})
	})
	mux.HandleFunc("/authorize", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		back := url.Values{"state": {q.Get("state")}}
		if f.deny {
			back.Set("error", "access_denied")
		} else {
			back.Set("code", "the-code")
			challenge, nonce = q.Get("code_challenge"), q.Get("nonce")
		}
		http.Redirect(w, r, q.Get("redirect_uri")+"?"+back.Encode(), http.StatusFound)
	})
	mux.HandleFunc("/token", func(w http.ResponseWriter, r *http.Request) {
		id, secret, _ := r.BasicAuth()
		sum := sha256.Sum256([]byte(r.FormValue("code_verifier")))
		if id != "glint" || secret != "secret" || r.FormValue("code") != "the-code" ||
			base64.RawURLEncoding.EncodeToString(sum[:]) != challenge {
			http.Error(w, `{"error":"invalid_grant"}`, http.StatusBadRequest)
			return
		}
		if f.nonce != "" {
			nonce = f.nonce
		}
		token := f.sign(map[string]any{
			"iss": f.url, "aud": "glint", "sub": f.subject, "exp": time.Now().Add(time.Hour).Unix(),
			"nonce": nonce, "email": f.email, "name": "Tess Ting",
		})
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{
			"access_token": "a", "token_type": "Bearer", "id_token": token,
		})
	})
	// The login code page: the person adds a passkey, then PocketID goes on
	// to the redirect, which must be one of its own paths.
	mux.HandleFunc("/lc/{code}", func(w http.ResponseWriter, r *http.Request) {
		f.loginCodes++
		next := r.URL.Query().Get("redirect")
		if r.PathValue("code") != "the-login-code" || !strings.HasPrefix(next, "/authorize?") {
			http.Error(w, "bad login code link", http.StatusBadRequest)
			return
		}
		http.Redirect(w, r, next, http.StatusFound)
	})
	mux.Handle("/", keys)
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	f.url = srv.URL
	keys.SetIssuer(srv.URL)
	return f
}

type app struct {
	url      string
	pool     *pgxpool.Pool
	provider *fakeProvider
	auth     *auth.Auth
}

func newApp(t *testing.T) *app {
	t.Helper()
	pool, err := database.Open(t.Context(), testdb.New(t), "")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if _, err := database.Migrate(t.Context(), pool, migrations.FS); err != nil {
		t.Fatal(err)
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	// Passkeys need a host name, not an IP address.
	_, port, _ := net.SplitHostPort(listener.Addr().String())
	base := &url.URL{Scheme: "http", Host: net.JoinHostPort("localhost", port)}
	provider := newFakeProvider(t)
	a := auth.New(auth.NewStore(pool), base, []auth.ProviderConfig{{
		Name: "pocketid", Label: "PocketID", IssuerURL: provider.url, ClientID: "glint", ClientSecret: "secret",
	}})
	web := fstest.MapFS{"index.html": {Data: []byte("website")}}
	srv := server.New("", server.WithWebsite(server.API(a, server.Services{}, ok, broken), web))
	go srv.Serve(listener)
	t.Cleanup(func() { srv.Close() })
	return &app{url: base.String(), pool: pool, provider: provider, auth: a}
}

// browser returns an HTTP client with its own cookies.
func browser(t *testing.T) *http.Client {
	t.Helper()
	jar, err := cookiejar.New(nil)
	if err != nil {
		t.Fatal(err)
	}
	return &http.Client{Jar: jar}
}

// signIn follows the whole redirect chain and returns the final address. On a
// new Glint, it signs in with a setup link, which makes them its Admin.
func (a *app) signIn(t *testing.T, client *http.Client) *url.URL {
	t.Helper()
	from := a.url + "/auth/pocketid/login"
	if setUp, err := a.auth.Store().IsSetUp(t.Context()); err != nil {
		t.Fatal(err)
	} else if !setUp {
		token, err := a.auth.Store().CreateSetupLink(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		from += "?setup=" + url.QueryEscape(token)
	}
	res, err := client.Get(from)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	return res.Request.URL
}

func (a *app) currentUser(t *testing.T, client *http.Client) (*glintv1.User, error) {
	t.Helper()
	res, err := glintv1connect.NewSessionServiceClient(client, a.url).
		GetCurrentUser(t.Context(), connect.NewRequest(&glintv1.GetCurrentUserRequest{}))
	if err != nil {
		return nil, err
	}
	return res.Msg.User, nil
}

func (a *app) count(t *testing.T, table string) int {
	t.Helper()
	var n int
	if err := a.pool.QueryRow(t.Context(), "SELECT count(*) FROM "+table).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func wantCode(t *testing.T, err error, code connect.Code) {
	t.Helper()
	if connect.CodeOf(err) != code {
		t.Fatalf("got error %v, want %v", err, code)
	}
}

func TestSignInAndOut(t *testing.T) {
	a := newApp(t)
	client := browser(t)
	if end := a.signIn(t, client); end.Path != "/" || end.RawQuery != "" {
		t.Fatalf("ended at %s", end)
	}
	user, err := a.currentUser(t, client)
	if err != nil {
		t.Fatal(err)
	}
	if user.Email != "tess@example.com" || user.Name != "Tess Ting" || user.Id == "" {
		t.Fatalf("got %v", user)
	}

	// Keep the cookie, to prove that the server ended the session.
	base, _ := url.Parse(a.url)
	old := client.Jar.Cookies(base)
	_, err = glintv1connect.NewSessionServiceClient(client, a.url).SignOut(t.Context(), connect.NewRequest(&glintv1.SignOutRequest{}))
	if err != nil {
		t.Fatal(err)
	}
	if left := client.Jar.Cookies(base); len(left) != 0 {
		t.Fatalf("cookies left after signing out: %v", left)
	}
	client.Jar.SetCookies(base, old)
	_, err = a.currentUser(t, client)
	wantCode(t, err, connect.CodeUnauthenticated)
}

func TestSigningInAgainUpdatesTheSameUser(t *testing.T) {
	a := newApp(t)
	a.signIn(t, browser(t))
	a.provider.email = "new@example.com"
	client := browser(t)
	a.signIn(t, client)
	user, err := a.currentUser(t, client)
	if err != nil {
		t.Fatal(err)
	}
	if user.Email != "new@example.com" || a.count(t, "users") != 1 || a.count(t, "sessions") != 2 {
		t.Fatalf("email=%s users=%d sessions=%d", user.Email, a.count(t, "users"), a.count(t, "sessions"))
	}
}

func TestExpiredSessionIsRejected(t *testing.T) {
	a := newApp(t)
	client := browser(t)
	a.signIn(t, client)
	if _, err := a.pool.Exec(t.Context(), `UPDATE sessions SET expires_at = now()`); err != nil {
		t.Fatal(err)
	}
	_, err := a.currentUser(t, client)
	wantCode(t, err, connect.CodeUnauthenticated)
}

func TestEveryMethodNeedsASession(t *testing.T) {
	a := newApp(t)
	// Ask the generated code for every method, so new ones are covered too.
	var procedures []string
	protoregistry.GlobalFiles.RangeFilesByPackage("glint.v1", func(file protoreflect.FileDescriptor) bool {
		for i := range file.Services().Len() {
			service := file.Services().Get(i)
			for j := range service.Methods().Len() {
				procedures = append(procedures, fmt.Sprintf("/%s/%s", service.FullName(), service.Methods().Get(j).Name()))
			}
		}
		return true
	})
	if len(procedures) < 10 {
		t.Fatalf("found only %d methods", len(procedures))
	}
	for _, procedure := range procedures {
		for _, protocol := range []string{"application/json", "application/grpc-web+proto"} {
			res, err := http.Post(a.url+procedure, protocol, strings.NewReader("{}"))
			if err != nil {
				t.Fatal(err)
			}
			body, _ := io.ReadAll(res.Body)
			res.Body.Close()
			denied := res.StatusCode == http.StatusUnauthorized || res.Header.Get("Grpc-Status") == "16" ||
				strings.Contains(strings.ToLower(string(body)), "grpc-status: 16")
			if !denied {
				t.Errorf("%s over %s: got %d %v %q", procedure, protocol, res.StatusCode, res.Header, body)
			}
		}
	}
}

func TestCrossOriginCallsAreRejected(t *testing.T) {
	a := newApp(t)
	client := browser(t)
	a.signIn(t, client)
	req, _ := http.NewRequest("POST", a.url+glintv1connect.SessionServiceSignOutProcedure, strings.NewReader("{}"))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", "https://evil.example")
	res, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusForbidden {
		t.Fatalf("got %d", res.StatusCode)
	}
	if _, err := a.currentUser(t, client); err != nil {
		t.Fatalf("the session should survive: %v", err)
	}
}

func TestFailedSignInsCreateNothing(t *testing.T) {
	tests := map[string]struct {
		setUp  func(*fakeProvider)
		path   string
		reason string
	}{
		"denied by provider": {func(f *fakeProvider) { f.deny = true }, "/auth/pocketid/login", "denied"},
		"wrong nonce":        {func(f *fakeProvider) { f.nonce = "other" }, "/auth/pocketid/login", "failed"},
		"forged callback":    {func(*fakeProvider) {}, "/auth/pocketid/callback?code=the-code&state=forged", "failed"},
		"empty state":        {func(*fakeProvider) {}, "/auth/pocketid/callback?code=the-code&state=", "failed"},
	}
	for name, tt := range tests {
		t.Run(name, func(t *testing.T) {
			a := newApp(t)
			tt.setUp(a.provider)
			res, err := browser(t).Get(a.url + tt.path)
			if err != nil {
				t.Fatal(err)
			}
			res.Body.Close()
			if got := res.Request.URL.Query().Get("sign_in_error"); got != tt.reason {
				t.Errorf("got reason %q, want %q", got, tt.reason)
			}
			if a.count(t, "users") != 0 || a.count(t, "sessions") != 0 {
				t.Error("a user or session was created")
			}
		})
	}
}

func TestTokenIsNotStored(t *testing.T) {
	a := newApp(t)
	client := browser(t)
	a.signIn(t, client)
	base, _ := url.Parse(a.url)
	token := client.Jar.Cookies(base)[0].Value
	var stored []byte
	if err := a.pool.QueryRow(t.Context(), `SELECT token_hash FROM sessions`).Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if want := sha256.Sum256([]byte(token)); string(stored) != string(want[:]) {
		t.Fatal("expected only the token's hash to be stored")
	}
}

func TestUninvitedPeopleAreRefused(t *testing.T) {
	a := newApp(t)
	// The setup link makes the first person its Admin.
	first := browser(t)
	a.signIn(t, first)
	if user, err := a.currentUser(t, first); err != nil || user.Role != glintv1.Role_ROLE_ADMIN {
		t.Fatalf("got %v, %v", user, err)
	}

	a.provider.subject, a.provider.email = "subject-2", "stranger@example.com"
	end := a.signIn(t, browser(t))
	if end.Query().Get("sign_in_error") != "not_invited" || end.Query().Get("email") != "stranger@example.com" {
		t.Fatalf("ended at %s", end)
	}
	if a.count(t, "users") != 1 || a.count(t, "sessions") != 1 {
		t.Fatal("a user or session was created")
	}
}

// invites stands in for the settings service, which opens invitation links.
type invites map[string]error

func (i invites) Open(_ context.Context, token string) (string, error) {
	err, ok := i[token]
	if !ok {
		return "", auth.ErrInviteUnknown
	}
	if token == "new-person" {
		return "the-login-code", err
	}
	return "", err
}

func TestInvitationLinksSignPeopleIn(t *testing.T) {
	a := newApp(t)
	a.auth.Invites = invites{"new-person": nil, "has-passkey": nil, "old": auth.ErrInviteExpired, "done": auth.ErrInviteUsed}
	a.signIn(t, browser(t))
	_, err := a.pool.Exec(t.Context(), `
		INSERT INTO invitations (name, email, role, provider, subject, subject_created, token_hash, expires_at)
		VALUES ('Ada', 'ada@example.com', 'viewer', 'pocketid', 'subject-ada', true, sha256('new-person'), now() + interval '1 day'),
		       ('Ben', 'ben@example.com', 'editor', 'pocketid', 'subject-ben', false, sha256('has-passkey'), now() + interval '1 day')`)
	if err != nil {
		t.Fatal(err)
	}

	// Without the link, the right PocketID user isn't enough: anyone there can
	// change their email to one that's about to be invited.
	a.provider.subject, a.provider.email = "subject-ada", "ada@example.com"
	if end := a.signIn(t, browser(t)); end.Query().Get("sign_in_error") != "invite_link" {
		t.Fatalf("without the link, ended at %s", end)
	}
	// Nor is the link enough for another PocketID user.
	a.provider.subject, a.provider.email = "subject-3", "cy@example.com"
	wrong, err := browser(t).Get(a.url + "/invite/has-passkey")
	if err != nil {
		t.Fatal(err)
	}
	wrong.Body.Close()
	if got := wrong.Request.URL.Query().Get("sign_in_error"); got != "not_invited" {
		t.Fatalf("someone else's link: %s", wrong.Request.URL)
	}
	if a.count(t, "users") != 1 {
		t.Fatal("a user was created")
	}

	// Someone new goes through PocketID's login code page, and arrives signed in.
	a.provider.subject, a.provider.email = "subject-ada", "ada@example.com"
	client := browser(t)
	res, err := client.Get(a.url + "/invite/new-person")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.Request.URL.Path != "/" || res.Request.URL.RawQuery != "" || a.provider.loginCodes != 1 {
		t.Fatalf("ended at %s after %d login codes", res.Request.URL, a.provider.loginCodes)
	}
	if user, err := a.currentUser(t, client); err != nil || user.Role != glintv1.Role_ROLE_VIEWER {
		t.Fatalf("got %v, %v", user, err)
	}

	// Someone with a passkey signs in without a login code.
	a.provider.subject, a.provider.email = "subject-ben", "ben@example.com"
	client = browser(t)
	res, err = client.Get(a.url + "/invite/has-passkey")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if user, err := a.currentUser(t, client); err != nil || user.Role != glintv1.Role_ROLE_EDITOR || a.provider.loginCodes != 1 {
		t.Fatalf("got %v, %v", user, err)
	}

	// A link mangled in copying, with more after the token, says so rather than asking to sign in.
	for token, reason := range map[string]string{"old": "expired", "done": "used", "unknown": "invalid", "new-person/n/nIf": "invalid", "": "invalid"} {
		res, err := browser(t).Get(a.url + "/invite/" + token)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if got := res.Request.URL.Query().Get("invite_error"); got != reason {
			t.Errorf("%s: got %q, want %q", token, got, reason)
		}
	}
}
