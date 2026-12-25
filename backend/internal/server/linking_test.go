package server_test

import (
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"

	"connectrpc.com/connect"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/gen/glint/v1/glintv1connect"
	"github.com/falsaffa/glint/backend/internal/server"
)

// startLinking begins linking the provider's identity to whoever is signed in
// with client, as the Account page does. It returns the status, and the
// provider's address to go to, or the reason it didn't start.
func (a *app) startLinking(t *testing.T, client *http.Client, provider string, headers ...string) (int, string) {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), http.MethodPost, a.url+"/auth/oidc/"+provider+"/link", nil)
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i+1 < len(headers); i += 2 {
		req.Header.Set(headers[i], headers[i+1])
	}
	res, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	data, _ := io.ReadAll(res.Body)
	var body struct{ URL, Error string }
	if json.Unmarshal(data, &body) != nil {
		return res.StatusCode, string(data)
	}
	if body.URL == "" {
		return res.StatusCode, body.Error
	}
	return res.StatusCode, body.URL
}

// link links the provider's identity to whoever is signed in with client, and
// returns where their browser ends up.
func (a *app) link(t *testing.T, client *http.Client, provider string) *url.URL {
	t.Helper()
	status, target := a.startLinking(t, client, provider)
	if status != http.StatusOK {
		t.Fatalf("starting to link: %d %s", status, target)
	}
	res, err := client.Get(target)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	return res.Request.URL
}

// halfway goes to the provider as it asks, and returns the callback it sends
// the browser to, without opening it.
func halfway(t *testing.T, client *http.Client, target string) string {
	t.Helper()
	stopped := *client
	stopped.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	res, err := stopped.Get(target)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	callback := res.Header.Get("Location")
	if res.StatusCode != http.StatusFound || !strings.Contains(callback, "/callback?") {
		t.Fatalf("the provider answered %d, to %q", res.StatusCode, callback)
	}
	return callback
}

// attemptCookie is the cookie that names a browser's sign-in with a provider.
func (a *app) attemptCookie(t *testing.T, client *http.Client) *http.Cookie {
	t.Helper()
	base, _ := url.Parse(a.url)
	for _, c := range client.Jar.Cookies(base) {
		if c.Name == "glint_sign_in" {
			return &http.Cookie{Name: c.Name, Value: c.Value, Path: "/"}
		}
	}
	t.Fatal("the browser has no sign-in under way")
	return nil
}

// plant puts cookies in a browser, as a page at a neighbouring address could.
func (a *app) plant(client *http.Client, cookies ...*http.Cookie) {
	base, _ := url.Parse(a.url)
	client.Jar.SetCookies(base, cookies)
}

func (a *app) identities(t *testing.T, client *http.Client) []*glintv1.LinkedIdentity {
	t.Helper()
	return must(t, glintv1connect.NewAccountServiceClient(client, a.url).ListWaysIn, &glintv1.ListWaysInRequest{}).Identities
}

func TestLinkingStartsOnlyFromGlintWhileSignedIn(t *testing.T) {
	a := newApp(t)
	admin := browser(t)
	a.signIn(t, admin)

	if status, reason := a.startLinking(t, browser(t), "acme"); status != http.StatusUnauthorized || reason != "signed_out" {
		t.Fatalf("without a session: %d %s", status, reason)
	}
	// A page elsewhere can't start it in a signed-in browser, even one at a
	// neighbouring address, which the session cookie is sent from.
	for _, site := range []string{"cross-site", "same-site"} {
		if status, _ := a.startLinking(t, admin, "acme", "Sec-Fetch-Site", site); status != http.StatusForbidden {
			t.Fatalf("from a %s page: %d", site, status)
		}
	}
	if status, _ := a.startLinking(t, admin, "nobody"); status != http.StatusNotFound {
		t.Fatalf("with an unknown provider: %d", status)
	}
	if got := a.count(t, "sign_in_attempts"); got != 0 {
		t.Fatalf("%d attempts were kept", got)
	}

	// An address alone no longer links anything, since any page can send a
	// browser to one.
	a.provider.subject = "subject-2"
	res, err := admin.Get(a.url + "/auth/oidc/acme/login?add")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if ended := res.Request.URL; ended.Path != "/account" || ended.Query().Get("link_error") != "failed" {
		t.Fatalf("ended at %s", ended)
	}
	if got := a.identities(t, admin); len(got) != 1 {
		t.Fatalf("has %d identities", len(got))
	}

	// From the Account page it works, once.
	status, target := a.startLinking(t, admin, "acme")
	if status != http.StatusOK {
		t.Fatalf("starting to link: %d %s", status, target)
	}
	callback, attempt := halfway(t, admin, target), a.attemptCookie(t, admin)
	for i, want := range []string{"/account?linked=1", "/?sign_in_error=failed"} {
		// The first time uses the attempt up, whatever cookie comes back.
		a.plant(admin, attempt)
		res, err := admin.Get(callback)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if got := res.Request.URL.RequestURI(); got != want {
			t.Fatalf("opening the callback, time %d: ended at %s", i+1, got)
		}
	}
	if got := a.identities(t, admin); len(got) != 2 {
		t.Fatalf("has %d identities", len(got))
	}
}

// Someone who gets an Admin's browser to finish a sign-in that they began
// themselves must not end up with a way in to the Admin's account.
func TestALinkSomeoneElseBeganLinksNothing(t *testing.T) {
	a := newApp(t)
	admin := browser(t)
	a.signIn(t, admin)
	tess, err := a.currentUser(t, admin)
	if err != nil {
		t.Fatal(err)
	}
	a.invite(t, "vic-link", "Vic", "vic@example.com", "editor")
	a.provider.subject, a.provider.email = "subject-vic", "vic@example.com"
	vic := browser(t)
	joined, err := vic.Get(a.url + "/auth/oidc/acme/login?invite=vic-link")
	if err != nil {
		t.Fatal(err)
	}
	joined.Body.Close()

	// Whoever it is has an account at the provider that isn't a way in yet.
	a.provider.subject, a.provider.email = "subject-other", "other@example.com"
	notLinked := func(t *testing.T, ended *url.URL, want string) {
		t.Helper()
		if got := ended.RequestURI(); got != want {
			t.Errorf("the Admin's browser ended at %s, not %s", got, want)
		}
		if got := a.identities(t, admin); len(got) != 1 {
			t.Fatalf("the Admin has %d identities", len(got))
		}
		who := browser(t)
		a.signIn(t, who)
		if user, err := a.currentUser(t, who); err == nil {
			t.Fatalf("the other account signs in as %s (%s), who is %s", user.Name, user.Id, tess.Id)
		} else {
			wantCode(t, err, connect.CodeUnauthenticated)
		}
	}
	finish := func(t *testing.T, callback string, cookie *http.Cookie) *url.URL {
		t.Helper()
		a.plant(admin, cookie)
		res, err := admin.Get(callback)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		return res.Request.URL
	}

	t.Run("a stranger's sign-in", func(t *testing.T) {
		stranger := browser(t)
		stopped := *stranger
		stopped.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
		started, err := stopped.Get(a.url + "/auth/oidc/acme/login")
		if err != nil {
			t.Fatal(err)
		}
		started.Body.Close()
		callback := halfway(t, stranger, started.Header.Get("Location"))
		ended := finish(t, callback, a.attemptCookie(t, stranger))
		notLinked(t, ended, "/?email=other%40example.com&sign_in_error=not_invited")
	})

	t.Run("a cookie that says it's for linking", func(t *testing.T) {
		stranger := browser(t)
		stopped := *stranger
		stopped.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
		started, err := stopped.Get(a.url + "/auth/oidc/acme/login")
		if err != nil {
			t.Fatal(err)
		}
		started.Body.Close()
		callback := halfway(t, stranger, started.Header.Get("Location"))
		state, _ := url.Parse(callback)
		// What the cookie held before Glint kept attempts itself.
		forged := state.Query().Get("state") + ".nonce.verifier.add."
		ended := finish(t, callback, &http.Cookie{Name: "glint_sign_in", Value: forged, Path: "/"})
		notLinked(t, ended, "/?sign_in_error=failed")
	})

	t.Run("a link that an Editor began", func(t *testing.T) {
		status, target := a.startLinking(t, vic, "acme")
		if status != http.StatusOK {
			t.Fatalf("starting to link: %d %s", status, target)
		}
		callback := halfway(t, vic, target)
		ended := finish(t, callback, a.attemptCookie(t, vic))
		notLinked(t, ended, "/account?link_error=another_account")
		// It was used up, so Vic can't finish it either.
		res, err := vic.Get(callback)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if got := res.Request.URL.RequestURI(); got != "/?sign_in_error=failed" {
			t.Fatalf("Vic's browser ended at %s", got)
		}
		if got := a.identities(t, vic); len(got) != 1 {
			t.Fatalf("Vic has %d identities", len(got))
		}
	})
}

func TestAnAttemptIsForItsProvider(t *testing.T) {
	a := newApp(t)
	admin := browser(t)
	a.signIn(t, admin)
	beta := newFakeProvider(t)
	must(t, glintv1connect.NewIdentityProviderServiceClient(admin, a.url).CreateIdentityProvider, &glintv1.CreateIdentityProviderRequest{
		Id: "beta", Name: "Beta SSO", Issuer: beta.url, ClientId: "glint", ClientSecret: "secret",
	})
	status, target := a.startLinking(t, admin, "acme")
	if status != http.StatusOK {
		t.Fatalf("starting to link: %d %s", status, target)
	}
	callback := strings.Replace(halfway(t, admin, target), "/auth/oidc/acme/", "/auth/oidc/beta/", 1)
	res, err := admin.Get(callback)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if got := res.Request.URL.RequestURI(); got != "/?sign_in_error=failed" {
		t.Fatalf("ended at %s", got)
	}
}

func TestBrowsersAreToldToUseOnlyHTTPS(t *testing.T) {
	base := serve(t, server.HTTPSOnly(http.NotFoundHandler()))
	res, err := http.Get(base + "/")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if got := res.Header.Get("Strict-Transport-Security"); got != "max-age=31536000" {
		t.Fatalf("got %q", got)
	}
}
