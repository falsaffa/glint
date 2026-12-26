// Package auth signs users in with OpenID Connect and guards the API.
package auth

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"sync"

	"connectrpc.com/connect"
	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"
	"github.com/jackc/pgx/v5"
	"golang.org/x/oauth2"

	"github.com/falsaffa/glint/backend/internal/audit"
)

// Cookies, as cookieName names them in browsers.
const (
	sessionCookie = "glint_session"
	// attemptCookie names the sign-in with a provider that's under way.
	attemptCookie = "glint_sign_in"
	// passkeyCookie names the challenge a passkey answers.
	passkeyCookie = "glint_passkey"
)

// Auth handles the sign-in redirects and checks sessions.
type Auth struct {
	store     *Store
	baseURL   *url.URL
	providers ProviderSource
	// discovered keeps each provider as last configured, with its discovery
	// document, until it changes.
	discovered sync.Map
	// passkeys is nil if Glint's address can't have passkeys, such as an IP
	// address. Config refuses most of those.
	passkeys *webauthn.WebAuthn
}

// ProviderSource says which identity providers people may sign in with. It's
// read on each sign-in, so changes need no restart.
type ProviderSource interface {
	// SignInProviders lists the providers that are on, in the order they were
	// added, with their client secrets.
	SignInProviders(ctx context.Context) ([]ProviderConfig, error)
}

// Providers is a fixed list of providers, for tests.
type Providers []ProviderConfig

func (p Providers) SignInProviders(context.Context) ([]ProviderConfig, error) { return p, nil }

// New sets up sign-in. baseURL is the address people open Glint at. providers
// may be nil, and then people sign in only with passkeys.
func New(store *Store, baseURL *url.URL, providers ProviderSource) *Auth {
	if providers == nil {
		providers = Providers(nil)
	}
	a := &Auth{store: store, baseURL: baseURL, providers: providers}
	passkeys, err := webauthn.New(&webauthn.Config{
		RPID:          baseURL.Hostname(),
		RPDisplayName: "Glint",
		RPOrigins:     []string{baseURL.Scheme + "://" + baseURL.Host},
		// Passkeys are the only thing needed to sign in, so they must check
		// that it's the person, with a fingerprint, face, or PIN.
		AuthenticatorSelection: protocol.AuthenticatorSelection{
			ResidentKey:        protocol.ResidentKeyRequirementRequired,
			RequireResidentKey: protocol.ResidentKeyRequired(),
			UserVerification:   protocol.VerificationRequired,
		},
		AttestationPreference: protocol.PreferNoAttestation,
	})
	if err != nil {
		slog.Warn("passkeys don't work at this address", "address", baseURL.String(), "error", err)
	} else {
		a.passkeys = passkeys
	}
	return a
}

// provider returns the provider with this ID if it's on, keeping its discovery
// document for as long as its settings stay the same.
func (a *Auth) provider(ctx context.Context, id string) (*provider, error) {
	configs, err := a.providers.SignInProviders(ctx)
	if err != nil {
		return nil, err
	}
	for _, cfg := range configs {
		if cfg.Name != id {
			continue
		}
		if known, ok := a.discovered.Load(id); ok && known.(*provider).ProviderConfig == cfg {
			return known.(*provider), nil
		}
		p := &provider{ProviderConfig: cfg, redirectURL: a.baseURL.JoinPath("auth", "oidc", cfg.Name, "callback").String()}
		a.discovered.Store(id, p)
		return p, nil
	}
	return nil, nil
}

// withProvider serves a provider's address, or nothing for one that's off.
func (a *Auth) withProvider(serve func(http.ResponseWriter, *http.Request, *provider)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		p, err := a.provider(r.Context(), r.PathValue("provider"))
		if err != nil {
			slog.Error("read identity providers", "error", err)
			http.Error(w, "Glint couldn't read its identity providers.", http.StatusInternalServerError)
			return
		}
		if p == nil {
			http.NotFound(w, r)
			return
		}
		serve(w, r, p)
	}
}

// Store returns where users and sessions are kept.
func (a *Auth) Store() *Store { return a.store }

// Register adds the endpoints that aren't API methods. All but linking work
// without a session.
func (a *Auth) Register(mux *http.ServeMux) {
	mux.HandleFunc("GET /auth/providers", a.listProviders)
	a.registerPasskeys(mux)
	a.registerLinks(mux)
	mux.HandleFunc("GET /auth/invitations/{token}", a.describeInvitation)
	mux.HandleFunc("GET /auth/oidc/{provider}/login", a.withProvider(a.login))
	// A POST that pages on other origins can't make, so only Glint's own
	// Account page can start linking.
	mux.Handle("POST /auth/oidc/{provider}/link", http.NewCrossOriginProtection().Handler(a.withProvider(a.startLinking)))
	mux.HandleFunc("GET /auth/oidc/{provider}/callback", a.withProvider(a.callback))
}

func (a *Auth) listProviders(w http.ResponseWriter, r *http.Request) {
	type item struct {
		Name  string `json:"name"`
		Label string `json:"label"`
		// Issuer is what Glint calls the provider in people's identities.
		Issuer string `json:"issuer"`
	}
	configs, err := a.providers.SignInProviders(r.Context())
	if err != nil {
		slog.Error("read identity providers", "error", err)
		http.Error(w, "Glint couldn't read its identity providers.", http.StatusInternalServerError)
		return
	}
	items := []item{}
	for _, p := range configs {
		items = append(items, item{Name: p.Name, Label: p.Label, Issuer: p.IssuerURL})
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(items)
}

// login starts signing in with a provider. With ?setup=, ?link=, or ?invite=
// and a link's token, it uses that setup link, sign-in link, or invitation.
func (a *Auth) login(w http.ResponseWriter, r *http.Request, p *provider) {
	// The page that sent them here may have a link's token in its address.
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Cache-Control", "no-store")
	query := r.URL.Query()
	if query.Has("add") {
		// Linking used to start here. Any page can send a browser to an
		// address, so it starts from the Account page now: see startLinking.
		target := a.baseURL.JoinPath("account")
		target.RawQuery = "link_error=failed"
		http.Redirect(w, r, target.String(), http.StatusFound)
		return
	}
	purpose := attempt{}
	switch {
	case query.Get("invite") != "":
		purpose.kind, purpose.token = kindInvite, query.Get("invite")
	case query.Get("setup") != "":
		purpose.kind, purpose.token = kindSetup, query.Get("setup")
	case query.Get("link") != "":
		purpose.kind, purpose.token = kindLink, query.Get("link")
	}
	// The token goes in the cookie after a dot, and none has one.
	if len(purpose.token) > 100 || strings.Contains(purpose.token, ".") {
		a.fail(w, r, p, "link_invalid", errors.New("malformed link token"))
		return
	}
	target, err := a.begin(w, r, p, purpose)
	if errors.Is(err, errUnreachable) {
		a.fail(w, r, p, "unavailable", err)
		return
	}
	if err != nil {
		a.fail(w, r, p, "failed", err)
		return
	}
	http.Redirect(w, r, target, http.StatusFound)
}

// startLinking begins adding the provider's identity to whoever is signed in,
// and answers with the provider's address to send the browser to. The attempt
// remembers who began it, and only they can finish it.
func (a *Auth) startLinking(w http.ResponseWriter, r *http.Request, p *provider) {
	user, err := a.sessionUser(r)
	if errors.Is(err, ErrNoSession) {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "signed_out"})
		return
	}
	if err != nil {
		slog.Error("linking an identity couldn't start", "provider", p.Name, "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed"})
		return
	}
	target, err := a.begin(w, r, p, attempt{kind: kindAdd, userID: user.ID})
	if errors.Is(err, errUnreachable) {
		slog.Warn("linking an identity couldn't start", "provider", p.Name, "error", err)
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "unavailable"})
		return
	}
	if err != nil {
		slog.Error("linking an identity couldn't start", "provider", p.Name, "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"url": target})
}

// errUnreachable means Glint couldn't read a provider's settings.
var errUnreachable = errors.New("provider is unreachable")

// begin starts an attempt at signing in with p, for purpose, and returns the
// provider's address to send the browser to. What the attempt is for stays in
// Glint. The browser gets only its ID, and the token of the link it came with,
// so nothing put in a browser's cookie can change what a callback does, or
// whose account it's for.
func (a *Auth) begin(w http.ResponseWriter, r *http.Request, p *provider, purpose attempt) (string, error) {
	try := purpose
	try.state, try.nonce, try.verifier = rand.Text(), rand.Text(), oauth2.GenerateVerifier()
	target, err := p.loginURL(try)
	if err != nil {
		return "", fmt.Errorf("%w: %w", errUnreachable, err)
	}
	id, err := a.store.saveAttempt(r.Context(), p.Name, try)
	if err != nil {
		return "", err
	}
	http.SetCookie(w, a.cookie(attemptCookie, id+"."+try.token, int(attemptDuration.Seconds())))
	return target, nil
}

// attemptOf returns the attempt this browser began with p, and forgets it, so
// its callback works once.
func (a *Auth) attemptOf(r *http.Request, p *provider) (attempt, error) {
	c, err := r.Cookie(a.cookieName(attemptCookie))
	if err != nil {
		return attempt{}, errNoAttempt
	}
	id, token, _ := strings.Cut(c.Value, ".")
	try, err := a.store.takeAttempt(r.Context(), p.Name, id)
	if err != nil {
		return attempt{}, err
	}
	try.token = token
	return try, nil
}

func (a *Auth) callback(w http.ResponseWriter, r *http.Request, p *provider) {
	w.Header().Set("Cache-Control", "no-store")
	http.SetCookie(w, a.cookie(attemptCookie, "", -1))

	try, err := a.attemptOf(r, p)
	if err != nil {
		a.fail(w, r, p, "failed", fmt.Errorf("no attempt to answer: %w", err))
		return
	}
	query := r.URL.Query()
	if try.state == "" || subtle.ConstantTimeCompare([]byte(query.Get("state")), []byte(try.state)) != 1 {
		a.fail(w, r, p, "failed", errors.New("state is missing or doesn't match"))
		return
	}
	if code := query.Get("error"); code != "" {
		reason := "failed"
		if code == "access_denied" {
			reason = "denied"
		}
		a.fail(w, r, p, reason, errors.New("provider returned an error: "+code))
		return
	}
	identity, err := p.identify(r.Context(), query.Get("code"), try)
	if err != nil {
		a.fail(w, r, p, "failed", err)
		return
	}
	var token string
	switch try.kind {
	case kindAdd:
		a.linkIdentity(w, r, p, identity, try.userID)
		return
	case kindSetup:
		token, err = a.store.SetUpWithIdentity(r.Context(), identity, try.token)
	case kindLink:
		token, err = a.store.SignInWithLink(r.Context(), try.token, func(tx pgx.Tx, userID string) error {
			if err := addIdentity(r.Context(), tx, userID, identity); err != nil {
				return err
			}
			return recordLinked(r.Context(), tx, userID, identity, "With a sign-in link")
		})
	case kindInvite:
		token, err = a.store.JoinWithIdentity(r.Context(), identity, try.token)
	default:
		token, err = a.store.SignIn(r.Context(), identity)
	}
	if reason := linkReason(err); reason != "" {
		a.fail(w, r, p, reason, err)
		return
	}
	if errors.Is(err, ErrIdentityTaken) {
		a.fail(w, r, p, "identity_taken", err)
		return
	}
	if errors.Is(err, ErrNotSetUp) {
		a.fail(w, r, p, "not_set_up", err)
		return
	}
	if errors.Is(err, ErrNotInvited) {
		// Shows the email they signed in with, so they can ask an admin.
		slog.Warn("sign-in refused", "provider", p.Name, "reason", "not invited")
		a.store.refusedIdentity(r.Context(), identity, err)
		target := a.baseURL.JoinPath("/")
		target.RawQuery = url.Values{"sign_in_error": {"not_invited"}, "email": {identity.Email}}.Encode()
		http.Redirect(w, r, target.String(), http.StatusFound)
		return
	}
	if errors.Is(err, ErrDeactivated) {
		a.store.refusedIdentity(r.Context(), identity, err)
		a.fail(w, r, p, "deactivated", err)
		return
	}
	if err != nil {
		a.fail(w, r, p, "failed", err)
		return
	}
	http.SetCookie(w, a.cookie(sessionCookie, token, int(SessionDuration.Seconds())))
	http.Redirect(w, r, a.baseURL.JoinPath("/").String(), http.StatusFound)
}

// fail returns to the sign-in page, which explains the reason.
func (a *Auth) fail(w http.ResponseWriter, r *http.Request, p *provider, reason string, err error) {
	slog.Warn("sign-in failed", "provider", p.Name, "reason", reason, "error", err)
	target := a.baseURL.JoinPath("/")
	target.RawQuery = url.Values{"sign_in_error": {reason}}.Encode()
	http.Redirect(w, r, target.String(), http.StatusFound)
}

// cookieName is what a cookie is called in browsers. Over HTTPS it starts with
// __Host-, and browsers then take the cookie only from Glint's own address,
// over HTTPS, for every path. Without it, a page at a neighbouring address,
// such as another subdomain, or someone on the network could give a browser
// one of Glint's cookies. Browsers refuse the prefix without HTTPS, which is
// only so on localhost.
func (a *Auth) cookieName(name string) string {
	if a.baseURL.Scheme == "https" {
		return "__Host-" + name
	}
	return name
}

// cookie makes one of Glint's cookies, which scripts can't read. A negative
// maxAge removes it.
func (a *Auth) cookie(name, value string, maxAge int) *http.Cookie {
	return &http.Cookie{
		Name:  a.cookieName(name),
		Value: value,
		// __Host- needs every path, and no domain.
		Path:     "/",
		MaxAge:   maxAge,
		HttpOnly: true,
		Secure:   a.baseURL.Scheme == "https",
		SameSite: http.SameSiteLaxMode,
	}
}

type contextKey struct{}

// WithUser returns a context for a request by the user. Require does this for
// each request, and tests can do it directly.
func WithUser(ctx context.Context, user User) context.Context {
	// What they do is recorded as theirs in the audit log.
	ctx = audit.WithActor(ctx, actorOf(user))
	return context.WithValue(ctx, contextKey{}, user)
}

// CurrentUser returns the signed-in user. It is always present behind Require.
func CurrentUser(ctx context.Context) User {
	user, _ := ctx.Value(contextKey{}).(User)
	return user
}

// Require rejects API calls without a valid session, and calls made by pages on
// other origins. It wraps whole handlers rather than being a Connect
// interceptor, so no kind of method can be left out by mistake.
func (a *Auth) Require(next http.Handler) http.Handler {
	errorWriter := connect.NewErrorWriter()
	reject := func(w http.ResponseWriter, r *http.Request, code connect.Code, message string) {
		errorWriter.Write(w, r, connect.NewError(code, errors.New(message)))
	}

	sessions := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := r.Cookie(a.cookieName(sessionCookie))
		if err != nil {
			reject(w, r, connect.CodeUnauthenticated, "sign in to continue")
			return
		}
		user, err := a.store.UserByToken(r.Context(), c.Value)
		if errors.Is(err, ErrNoSession) {
			reject(w, r, connect.CodeUnauthenticated, "sign in to continue")
			return
		}
		if err != nil {
			slog.Error("session check failed", "error", err)
			reject(w, r, connect.CodeInternal, "couldn't check your session")
			return
		}
		next.ServeHTTP(w, r.WithContext(WithUser(r.Context(), user)))
	})

	origins := http.NewCrossOriginProtection()
	origins.SetDenyHandler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reject(w, r, connect.CodePermissionDenied, "cross-origin requests aren't allowed")
	}))
	return origins.Handler(sessions)
}

// WithSession is Require for handlers that answer someone signed out in their
// own way, such as /images/{id}, which says 404 to them as to anyone who can't
// see an image. It adds the signed-in user to the request, if there is one,
// and refuses requests from other sites that change something.
func (a *Auth) WithSession(next http.Handler) http.Handler {
	sessions := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user, err := a.sessionUser(r)
		switch {
		case errors.Is(err, ErrNoSession):
			next.ServeHTTP(w, r)
		case err != nil:
			slog.Error("session check failed", "error", err)
			http.Error(w, "Couldn't check your session.", http.StatusInternalServerError)
		default:
			next.ServeHTTP(w, r.WithContext(WithUser(r.Context(), user)))
		}
	})
	origins := http.NewCrossOriginProtection()
	origins.SetDenyHandler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "Cross-origin requests aren't allowed.", http.StatusForbidden)
	}))
	return origins.Handler(sessions)
}

type appKey struct{}

// WithApp marks a request as an AI app's, made for its user. name is what the
// app calls itself.
func WithApp(ctx context.Context, name string) context.Context {
	return context.WithValue(ctx, appKey{}, name)
}

// FromApp says whether an AI app made the request, rather than the website.
func FromApp(ctx context.Context) bool { return ctx.Value(appKey{}) != nil }

// AppName is the name of the AI app that made the request, or empty for the
// website.
func AppName(ctx context.Context) string {
	name, _ := ctx.Value(appKey{}).(string)
	return name
}
