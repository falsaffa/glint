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
	"github.com/falsaffa/glint/backend/internal/audit"
	"github.com/falsaffa/glint/backend/internal/audit/audittest"
	"github.com/falsaffa/glint/backend/internal/auditlog"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/database"
	"github.com/falsaffa/glint/backend/internal/email"
	"github.com/falsaffa/glint/backend/internal/idp"
	"github.com/falsaffa/glint/backend/internal/scim"
	"github.com/falsaffa/glint/backend/internal/secret"
	"github.com/falsaffa/glint/backend/internal/server"
	"github.com/falsaffa/glint/backend/internal/settings"
	"github.com/falsaffa/glint/backend/internal/testdb"
	"github.com/falsaffa/glint/backend/migrations"
)

// fakeProvider approves every sign-in as the same person, and checks the
// client secret, code, and PKCE verifier as a real provider would.
type fakeProvider struct {
	url     string
	email   string
	subject string
	// deny makes it refuse access.
	deny bool
	// unverified makes it say the email isn't verified.
	unverified bool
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
			"nonce": nonce, "email": f.email, "name": "Tess Ting", "email_verified": !f.unverified,
		})
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{
			"access_token": "a", "token_type": "Bearer", "id_token": token,
		})
	})
	mux.Handle("/", keys)
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	f.url = srv.URL
	keys.SetIssuer(srv.URL)
	return f
}

type app struct {
	url       string
	pool      *pgxpool.Pool
	provider  *fakeProvider
	auth      *auth.Auth
	providers *idp.Store
	// log saves what's opened and run.
	log *audit.Writer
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
	log := audittest.Writer(t, pool)
	provider := newFakeProvider(t)
	providers := addProvider(t, pool, provider)
	a := auth.New(auth.NewStore(pool), base, providers)
	web := fstest.MapFS{"index.html": {Data: []byte("website")}}
	box, err := secret.NewBox("0123456789abcdef0123456789abcdef")
	if err != nil {
		t.Fatal(err)
	}
	services := server.Services{
		Email:             &email.Service{Mailer: email.NewMailer(email.NewStore(pool, box), base, false), BaseURL: base},
		IdentityProviders: &idp.Service{Store: providers, BaseURL: base},
		Settings:          &settings.Service{Store: settings.NewStore(pool), Email: sentNowhere{}, BaseURL: base, SignInLinks: a.Store()},
		AuditLog:          &auditlog.Service{Store: auditlog.NewStore(pool, log)},
		SCIM:              scim.New(pool, providers, settings.NewStore(pool), base),
	}
	srv := server.New("", server.WithWebsite(server.API(a, services, ok, broken), http.NotFoundHandler(), web, ""))
	go srv.Serve(listener)
	t.Cleanup(func() { srv.Close() })
	return &app{url: base.String(), pool: pool, provider: provider, auth: a, providers: providers, log: log}
}

// sentNowhere stands for a mail server.
type sentNowhere struct{}

func (sentNowhere) IsSetUp(context.Context) (bool, error) { return true, nil }

func (sentNowhere) Send(context.Context, email.Message) error { return nil }

// addProvider adds the fake provider as an Admin would, as acme.
func addProvider(t *testing.T, pool *pgxpool.Pool, provider *fakeProvider) *idp.Store {
	t.Helper()
	box, err := secret.NewBox("0123456789abcdef0123456789abcdef")
	if err != nil {
		t.Fatal(err)
	}
	store := idp.NewStore(pool, box)
	if _, err := store.Create(t.Context(), idp.Provider{ID: "acme", Name: "Acme SSO", Issuer: provider.url, ClientID: "glint"}, "secret", ""); err != nil {
		t.Fatal(err)
	}
	return store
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
	from := a.url + "/auth/oidc/acme/login"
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
		"denied by provider": {func(f *fakeProvider) { f.deny = true }, "/auth/oidc/acme/login", "denied"},
		"wrong nonce":        {func(f *fakeProvider) { f.nonce = "other" }, "/auth/oidc/acme/login", "failed"},
		"forged callback":    {func(*fakeProvider) {}, "/auth/oidc/acme/callback?code=the-code&state=forged", "failed"},
		"empty state":        {func(*fakeProvider) {}, "/auth/oidc/acme/callback?code=the-code&state=", "failed"},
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

// invite saves an open invitation with the token, as an admin would.
func (a *app) invite(t *testing.T, token, name, email, role string) {
	t.Helper()
	_, err := a.pool.Exec(t.Context(), `
		INSERT INTO invitations (name, email, role, token_hash, expires_at)
		VALUES ($1, $2, $3, sha256($4::bytea), now() + interval '1 day')`, name, email, role, token)
	if err != nil {
		t.Fatal(err)
	}
}

// describeInvitation returns what an invitation's page is told about it.
func (a *app) describeInvitation(t *testing.T, token string) (int, map[string]string) {
	t.Helper()
	res, err := http.Get(a.url + "/auth/invitations/" + url.PathEscape(token))
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	body := map[string]string{}
	json.NewDecoder(res.Body).Decode(&body)
	return res.StatusCode, body
}

func TestInvitationLinksLetPeopleJoin(t *testing.T) {
	a := newApp(t)
	a.signIn(t, browser(t))
	a.invite(t, "ada-link", "Ada", "ada@example.com", "viewer")

	status, body := a.describeInvitation(t, "ada-link")
	if status != http.StatusOK || body["name"] != "Ada" || body["email"] != "ada@example.com" || body["role"] != "viewer" {
		t.Fatalf("got %d %v", status, body)
	}

	// Without the link, someone at the provider isn't let in, even with the
	// invited email.
	a.provider.subject, a.provider.email = "subject-ada", "ada@example.com"
	if end := a.signIn(t, browser(t)); end.Query().Get("sign_in_error") != "not_invited" {
		t.Fatalf("without the link, ended at %s", end)
	}
	if a.count(t, "users") != 1 {
		t.Fatal("a user was created")
	}

	// With it, they join with the invitation's role, whatever their email is there.
	a.provider.email = "ada@elsewhere.example.com"
	client := browser(t)
	res, err := client.Get(a.url + "/auth/oidc/acme/login?invite=ada-link")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.Request.URL.Path != "/" || res.Request.URL.RawQuery != "" {
		t.Fatalf("ended at %s", res.Request.URL)
	}
	if user, err := a.currentUser(t, client); err != nil || user.Role != glintv1.Role_ROLE_VIEWER || user.Email != "ada@elsewhere.example.com" {
		t.Fatalf("got %v, %v", user, err)
	}

	// The link works once, and says so.
	a.provider.subject = "subject-other"
	for token, reason := range map[string]string{"ada-link": "link_used", "unknown": "link_invalid", "a.b": "link_invalid"} {
		res, err := browser(t).Get(a.url + "/auth/oidc/acme/login?invite=" + url.QueryEscape(token))
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if got := res.Request.URL.Query().Get("sign_in_error"); got != reason {
			t.Errorf("%s: got %q, want %q", token, got, reason)
		}
	}
	for token, reason := range map[string]string{"ada-link": "link_used", "unknown": "link_invalid"} {
		if status, body := a.describeInvitation(t, token); status != http.StatusNotFound || body["error"] != reason {
			t.Errorf("%s: got %d %v", token, status, body)
		}
	}
	if a.count(t, "users") != 2 {
		t.Fatalf("%d users", a.count(t, "users"))
	}

	// An old invitation link, from an email, opens the website's page.
	res, err = http.Get(a.url + "/invite/some-token")
	if err != nil {
		t.Fatal(err)
	}
	page, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if string(page) != "website" {
		t.Fatalf("got %q", page)
	}
}

func TestWithoutAProviderPeopleUsePasskeys(t *testing.T) {
	pool, err := database.Open(t.Context(), testdb.New(t), "")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if _, err := database.Migrate(t.Context(), pool, migrations.FS); err != nil {
		t.Fatal(err)
	}
	a := auth.New(auth.NewStore(pool), &url.URL{Scheme: "http", Host: "localhost:1228"}, nil)
	srv := httptest.NewServer(server.API(a, server.Services{}, ok, broken))
	t.Cleanup(srv.Close)

	res, err := http.Get(srv.URL + "/auth/providers")
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if strings.TrimSpace(string(body)) != "[]" {
		t.Fatalf("providers: %s", body)
	}
	// Nothing sends anyone to a provider.
	noRedirects := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err = noRedirects.Get(srv.URL + "/auth/oidc/acme/login")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode < 400 || res.Header.Get("Location") != "" {
		t.Fatalf("signing in with a provider: %d %s", res.StatusCode, res.Header.Get("Location"))
	}
}
