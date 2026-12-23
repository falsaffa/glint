package server_test

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/encoding/protojson"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/gen/glint/v1/glintv1connect"
	"github.com/falsaffa/glint/backend/internal/idp"
)

// signedInProviders are the providers the sign-in page offers.
func (a *app) signedInProviders(t *testing.T) []string {
	t.Helper()
	res, err := http.Get(a.url + "/auth/providers")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var items []struct{ Name, Label string }
	if err := json.NewDecoder(res.Body).Decode(&items); err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, item := range items {
		names = append(names, item.Name+":"+item.Label)
	}
	return names
}

// loginStatus starts signing in with a provider, without following where it sends them.
func (a *app) loginStatus(t *testing.T, id string) (int, string) {
	t.Helper()
	noRedirects := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := noRedirects.Get(a.url + "/auth/oidc/" + id + "/login")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	return res.StatusCode, res.Header.Get("Location")
}

func TestAdminsAddIdentityProviders(t *testing.T) {
	a := newApp(t)
	admin := browser(t)
	a.signIn(t, admin)
	providers := glintv1connect.NewIdentityProviderServiceClient(admin, a.url)

	beta := newFakeProvider(t)
	res, err := providers.CreateIdentityProvider(t.Context(), connect.NewRequest(&glintv1.CreateIdentityProviderRequest{
		Id: "beta", Name: "Beta SSO", Issuer: beta.url, ClientId: "glint", ClientSecret: "secret",
	}))
	if err != nil {
		t.Fatal(err)
	}
	if got := res.Msg.Provider; got.CallbackUrl != a.url+"/auth/oidc/beta/callback" || !got.Enabled {
		t.Fatalf("got %+v", got)
	}

	// The sign-in page offers it at once, and it signs people in, with no restart.
	if got := a.signedInProviders(t); !slices.Equal(got, []string{"acme:Acme SSO", "beta:Beta SSO"}) {
		t.Fatalf("offered %v", got)
	}
	if status, location := a.loginStatus(t, "beta"); status != http.StatusFound || !strings.HasPrefix(location, beta.url+"/authorize") {
		t.Fatalf("signing in: %d %s", status, location)
	}
	link, err := admin.Get(a.url + "/auth/oidc/beta/login?add")
	if err != nil {
		t.Fatal(err)
	}
	link.Body.Close()
	list, err := providers.ListIdentityProviders(t.Context(), connect.NewRequest(&glintv1.ListIdentityProvidersRequest{}))
	if err != nil {
		t.Fatal(err)
	}
	if len(list.Msg.Providers) != 2 || list.Msg.Providers[1].People != 1 || list.Msg.CallbackBase != a.url+"/auth/oidc/" {
		t.Fatalf("listed %v", list.Msg)
	}

	// No answer has a client secret.
	data, _ := protojson.Marshal(list.Msg)
	if strings.Contains(string(data), "secret") {
		t.Fatalf("the list has a secret: %s", data)
	}

	// Only Admins set them up.
	a.invite(t, "vic-link", "Vic", "vic@example.com", "editor")
	a.provider.subject, a.provider.email = "subject-vic", "vic@example.com"
	vic := browser(t)
	joined, err := vic.Get(a.url + "/auth/oidc/acme/login?invite=vic-link")
	if err != nil {
		t.Fatal(err)
	}
	joined.Body.Close()
	_, err = glintv1connect.NewIdentityProviderServiceClient(vic, a.url).
		ListIdentityProviders(t.Context(), connect.NewRequest(&glintv1.ListIdentityProvidersRequest{}))
	wantCode(t, err, connect.CodePermissionDenied)
}

func TestProvidersGlintCantReadArentAdded(t *testing.T) {
	a := newApp(t)
	admin := browser(t)
	a.signIn(t, admin)
	providers := glintv1connect.NewIdentityProviderServiceClient(admin, a.url)

	// Its discovery document names another issuer.
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"issuer": "https://elsewhere.example.com", "authorization_endpoint": "https://elsewhere.example.com/a", "token_endpoint": "https://elsewhere.example.com/t", "jwks_uri": "https://elsewhere.example.com/k"}`)
	}))
	t.Cleanup(other.Close)

	for name, issuer := range map[string]string{
		"nothing there":  "http://127.0.0.1:1",
		"another issuer": other.URL,
		"not an address": "acme.okta.com",
	} {
		t.Run(name, func(t *testing.T) {
			_, err := providers.CreateIdentityProvider(t.Context(), connect.NewRequest(&glintv1.CreateIdentityProviderRequest{
				Id: "beta", Name: "Beta", Issuer: issuer, ClientId: "glint", ClientSecret: "secret",
			}))
			wantCode(t, err, connect.CodeInvalidArgument)
		})
	}
	for name, req := range map[string]*glintv1.CreateIdentityProviderRequest{
		"an ID that isn't one": {Id: "Beta SSO", Name: "Beta", Issuer: a.provider.url, ClientId: "glint", ClientSecret: "secret"},
		"no secret":            {Id: "beta", Name: "Beta", Issuer: a.provider.url, ClientId: "glint"},
		"no name":              {Id: "beta", Issuer: a.provider.url, ClientId: "glint", ClientSecret: "secret"},
	} {
		t.Run(name, func(t *testing.T) {
			_, err := providers.CreateIdentityProvider(t.Context(), connect.NewRequest(req))
			wantCode(t, err, connect.CodeInvalidArgument)
		})
	}
	// One issuer is one provider, since people's identities name it.
	_, err := providers.CreateIdentityProvider(t.Context(), connect.NewRequest(&glintv1.CreateIdentityProviderRequest{
		Id: "acme-again", Name: "Acme again", Issuer: a.provider.url, ClientId: "glint", ClientSecret: "secret",
	}))
	wantCode(t, err, connect.CodeAlreadyExists)
	if a.count(t, "identity_providers") != 1 {
		t.Fatal("a provider was added")
	}
}

func TestTurningAProviderOffRefusesItsSignIns(t *testing.T) {
	a := newApp(t)
	admin := browser(t)
	a.signIn(t, admin)
	providers := glintv1connect.NewIdentityProviderServiceClient(admin, a.url)
	turn := func(on bool) {
		t.Helper()
		if _, err := providers.UpdateIdentityProvider(t.Context(), connect.NewRequest(&glintv1.UpdateIdentityProviderRequest{
			Id: "acme", Name: "Acme SSO", ClientId: "glint", Enabled: on,
		})); err != nil {
			t.Fatal(err)
		}
	}

	turn(false)
	if got := a.signedInProviders(t); len(got) != 0 {
		t.Fatalf("offered %v", got)
	}
	if status, _ := a.loginStatus(t, "acme"); status != http.StatusNotFound {
		t.Fatalf("signing in with a provider that's off: %d", status)
	}

	// Turned on again, the people at it sign in as before, with the secret kept.
	turn(true)
	if end := a.signIn(t, browser(t)); end.Query().Get("sign_in_error") != "" {
		t.Fatalf("ended at %s", end)
	}
}

func TestRemovingAProvider(t *testing.T) {
	a := newApp(t)
	admin := browser(t)
	a.signIn(t, admin)
	providers := glintv1connect.NewIdentityProviderServiceClient(admin, a.url)
	remove := func() error {
		_, err := providers.DeleteIdentityProvider(t.Context(), connect.NewRequest(&glintv1.DeleteIdentityProviderRequest{Id: "acme"}))
		return err
	}

	// It's the admin's only way in.
	wantCode(t, remove(), connect.CodeFailedPrecondition)

	// With another, it goes, and the identities at it with it.
	if _, err := a.pool.Exec(t.Context(), `
		INSERT INTO identities (user_id, issuer, subject) SELECT id, 'https://other.example.com', 'x' FROM users`); err != nil {
		t.Fatal(err)
	}
	if err := remove(); err != nil {
		t.Fatal(err)
	}
	var left int
	if err := a.pool.QueryRow(t.Context(), `SELECT count(*) FROM identities WHERE issuer = $1`, a.provider.url).Scan(&left); err != nil || left != 0 {
		t.Fatalf("%d identities left, %v", left, err)
	}
	if got := a.signedInProviders(t); len(got) != 0 {
		t.Fatalf("offered %v", got)
	}
}

func TestACodeFromOneProviderWorksOnlyThere(t *testing.T) {
	a := newApp(t)
	a.signIn(t, browser(t))
	beta := newFakeProvider(t)
	if _, err := a.providers.Create(t.Context(), idp.Provider{ID: "beta", Name: "Beta", Issuer: beta.url, ClientID: "glint"}, "secret", ""); err != nil {
		t.Fatal(err)
	}

	// Someone starts signing in with Acme, which sends them back with a code.
	client := browser(t)
	client.CheckRedirect = func(req *http.Request, _ []*http.Request) error {
		if strings.HasSuffix(req.URL.Path, "/callback") {
			return http.ErrUseLastResponse
		}
		return nil
	}
	res, err := client.Get(a.url + "/auth/oidc/acme/login")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	back, err := url.Parse(res.Header.Get("Location"))
	if err != nil || back.Query().Get("code") == "" {
		t.Fatalf("Acme sent them to %q", res.Header.Get("Location"))
	}

	// Taken to Beta's callback, with the cookie from Acme too, it doesn't work.
	acme, _ := url.Parse(a.url + "/auth/oidc/acme/")
	betaPath, _ := url.Parse(a.url + "/auth/oidc/beta/")
	client.Jar.SetCookies(betaPath, client.Jar.Cookies(acme))
	client.CheckRedirect = nil
	end, err := client.Get(a.url + "/auth/oidc/beta/callback?" + back.RawQuery)
	if err != nil {
		t.Fatal(err)
	}
	end.Body.Close()
	if end.Request.URL.Query().Get("sign_in_error") != "failed" {
		t.Fatalf("ended at %s", end.Request.URL)
	}
	if _, err := a.currentUser(t, client); connect.CodeOf(err) != connect.CodeUnauthenticated {
		t.Fatalf("signed in: %v", err)
	}
}

func TestTheFirstProviderAdoptsPocketIDIdentities(t *testing.T) {
	a := newApp(t)
	a.signIn(t, browser(t))
	if _, err := a.pool.Exec(t.Context(), `
		INSERT INTO identities (user_id, issuer, subject) SELECT id, 'pocketid', 'from-before' FROM users`); err != nil {
		t.Fatal(err)
	}
	beta := newFakeProvider(t)
	if _, err := a.providers.Create(t.Context(), idp.Provider{ID: "beta", Name: "PocketID", Issuer: beta.url, ClientID: "glint"}, "secret", ""); err != nil {
		t.Fatal(err)
	}
	var issuer string
	if err := a.pool.QueryRow(t.Context(), `SELECT issuer FROM identities WHERE subject = 'from-before'`).Scan(&issuer); err != nil || issuer != beta.url {
		t.Fatalf("got %q, %v", issuer, err)
	}
}
