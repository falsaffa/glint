// Package auth signs users in with OpenID Connect and guards the API.
package auth

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"

	"connectrpc.com/connect"
	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"
	"github.com/jackc/pgx/v5"
	"golang.org/x/oauth2"
)

const (
	sessionCookie = "glint_session"
	attemptCookie = "glint_sign_in"
	// passkeyCookie names the challenge a passkey answers.
	passkeyCookie = "glint_passkey"
)

// Auth handles the sign-in redirects and checks sessions.
type Auth struct {
	store     *Store
	baseURL   *url.URL
	providers []*provider
	// passkeys is nil if Glint's address can't have passkeys, such as an IP
	// address. Config refuses most of those.
	passkeys *webauthn.WebAuthn
	// Invites opens invitation links. Without it, they don't work.
	Invites Invites
}

// Invites opens the link in an invitation.
type Invites interface {
	// Open checks an invitation's token. It returns a PocketID login code when
	// the person has no passkey yet, or "" when they can sign in as usual.
	Open(ctx context.Context, token string) (loginCode string, err error)
}

// Why an invitation link doesn't work. The page explains each one.
var (
	ErrInviteUnknown = errors.New("invalid")
	ErrInviteExpired = errors.New("expired")
	ErrInviteUsed    = errors.New("used")
)

// invitingProvider is the provider whose users Glint invites.
const invitingProvider = "pocketid"

// New sets up sign-in. baseURL is the address people open Glint at.
func New(store *Store, baseURL *url.URL, configs []ProviderConfig) *Auth {
	a := &Auth{store: store, baseURL: baseURL}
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
	for _, cfg := range configs {
		a.providers = append(a.providers, &provider{
			ProviderConfig: cfg,
			redirectURL:    baseURL.JoinPath("auth", cfg.Name, "callback").String(),
		})
	}
	return a
}

// Store returns where users and sessions are kept.
func (a *Auth) Store() *Store { return a.store }

// Register adds the endpoints that work without a session.
func (a *Auth) Register(mux *http.ServeMux) {
	mux.HandleFunc("GET /auth/providers", a.listProviders)
	a.registerPasskeys(mux)
	a.registerLinks(mux)
	mux.HandleFunc("GET /invite/{token}", a.invite)
	// Anything else under /invite/ is a link broken in copying, such as one
	// that ran on into the text after it.
	mux.HandleFunc("GET /invite/", func(w http.ResponseWriter, r *http.Request) { a.inviteFailed(w, r, ErrInviteUnknown) })
	for _, p := range a.providers {
		mux.HandleFunc("GET /auth/"+p.Name+"/login", func(w http.ResponseWriter, r *http.Request) { a.login(w, r, p) })
		mux.HandleFunc("GET /auth/"+p.Name+"/callback", func(w http.ResponseWriter, r *http.Request) { a.callback(w, r, p) })
	}
}

func (a *Auth) listProviders(w http.ResponseWriter, _ *http.Request) {
	type item struct {
		Name  string `json:"name"`
		Label string `json:"label"`
		// Issuer is what Glint calls the provider in people's identities.
		Issuer string `json:"issuer"`
	}
	items := []item{}
	for _, p := range a.providers {
		items = append(items, item{Name: p.Name, Label: p.Label, Issuer: p.Name})
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(items)
}

// login starts signing in with a provider. With ?setup= or ?link= and a link's
// token, it uses that setup or sign-in link. With ?add, it adds the identity to
// whoever is signed in.
func (a *Auth) login(w http.ResponseWriter, r *http.Request, p *provider) {
	query := r.URL.Query()
	purpose := attempt{}
	switch {
	case query.Get("setup") != "":
		purpose.kind, purpose.token = kindSetup, query.Get("setup")
	case query.Get("link") != "":
		purpose.kind, purpose.token = kindLink, query.Get("link")
	case query.Has("add"):
		purpose.kind = kindAdd
	}
	if len(purpose.token) > 100 || strings.Contains(purpose.token, ".") {
		a.fail(w, r, p, "link_invalid", errors.New("malformed link token"))
		return
	}
	target, err := a.startAttempt(w, p, purpose, 10*time.Minute)
	if err != nil {
		a.fail(w, r, p, "unavailable", err)
		return
	}
	http.Redirect(w, r, target, http.StatusFound)
}

// startAttempt begins signing in, and returns the provider's address for it.
// purpose says what it's for, beyond signing in.
func (a *Auth) startAttempt(w http.ResponseWriter, p *provider, purpose attempt, lasts time.Duration) (string, error) {
	try := attempt{state: rand.Text(), nonce: rand.Text(), verifier: oauth2.GenerateVerifier(), kind: purpose.kind, token: purpose.token}
	target, err := p.loginURL(try)
	if err != nil {
		return "", err
	}
	// None of these values contain a dot.
	value := strings.Join([]string{try.state, try.nonce, try.verifier, try.kind, try.token}, ".")
	http.SetCookie(w, a.cookie(attemptCookie, value, "/auth/"+p.Name+"/", int(lasts.Seconds())))
	w.Header().Set("Cache-Control", "no-store")
	return target, nil
}

// invite opens an invitation link. Someone new gets a PocketID login code, adds
// a passkey, and then signs in to Glint as usual, so they arrive signed in.
func (a *Auth) invite(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	// The link carries the token in its path, so keep it out of the next page's Referer.
	w.Header().Set("Referrer-Policy", "no-referrer")
	var p *provider
	for _, candidate := range a.providers {
		if candidate.Name == invitingProvider {
			p = candidate
		}
	}
	if p == nil || a.Invites == nil {
		a.inviteFailed(w, r, ErrInviteUnknown)
		return
	}
	token := r.PathValue("token")
	code, err := a.Invites.Open(r.Context(), token)
	if err != nil {
		a.inviteFailed(w, r, err)
		return
	}
	// Adding a passkey takes a while, so the attempt lasts as long as the login code.
	target, err := a.startAttempt(w, p, attempt{kind: kindInvite, token: token}, 30*time.Minute)
	if err != nil {
		a.fail(w, r, p, "unavailable", err)
		return
	}
	if code != "" {
		target = loginCodeURL(p.IssuerURL, code, target)
	}
	http.Redirect(w, r, target, http.StatusFound)
}

// loginCodeURL is PocketID's page for a login code. After it, PocketID goes on
// to sign in to Glint, which it only does for a path on its own origin.
func loginCodeURL(issuer, code, authorize string) string {
	base, err := url.Parse(issuer)
	if err != nil {
		return authorize
	}
	target := base.JoinPath("lc", code)
	if next, err := url.Parse(authorize); err == nil && next.Scheme == base.Scheme && next.Host == base.Host {
		target.RawQuery = url.Values{"redirect": {next.RequestURI()}}.Encode()
	}
	return target.String()
}

func (a *Auth) inviteFailed(w http.ResponseWriter, r *http.Request, err error) {
	var reason string
	switch {
	case errors.Is(err, ErrInviteExpired), errors.Is(err, ErrInviteUsed), errors.Is(err, ErrInviteUnknown):
		reason = err.Error()
	default:
		slog.Error("opening an invitation failed", "error", err)
		reason = "unavailable"
	}
	target := a.baseURL.JoinPath("/")
	target.RawQuery = url.Values{"invite_error": {reason}}.Encode()
	http.Redirect(w, r, target.String(), http.StatusFound)
}

func (a *Auth) callback(w http.ResponseWriter, r *http.Request, p *provider) {
	w.Header().Set("Cache-Control", "no-store")
	http.SetCookie(w, a.cookie(attemptCookie, "", "/auth/"+p.Name+"/", -1))

	var try attempt
	if c, err := r.Cookie(attemptCookie); err == nil {
		if parts := strings.Split(c.Value, "."); len(parts) == 5 {
			try = attempt{state: parts[0], nonce: parts[1], verifier: parts[2], kind: parts[3], token: parts[4]}
		}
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
		a.linkIdentity(w, r, p, identity)
		return
	case kindSetup:
		token, err = a.store.SetUpWithIdentity(r.Context(), identity, try.token)
	case kindLink:
		token, err = a.store.SignInWithLink(r.Context(), try.token, func(tx pgx.Tx, userID string) error {
			return addIdentity(r.Context(), tx, userID, identity)
		})
	case kindInvite:
		token, err = a.store.SignInInvited(r.Context(), identity, try.token)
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
		target := a.baseURL.JoinPath("/")
		target.RawQuery = url.Values{"sign_in_error": {"not_invited"}, "email": {identity.Email}}.Encode()
		http.Redirect(w, r, target.String(), http.StatusFound)
		return
	}
	if errors.Is(err, ErrNeedsInviteLink) {
		a.fail(w, r, p, "invite_link", err)
		return
	}
	if errors.Is(err, ErrDeactivated) {
		a.fail(w, r, p, "deactivated", err)
		return
	}
	if err != nil {
		a.fail(w, r, p, "failed", err)
		return
	}
	http.SetCookie(w, a.cookie(sessionCookie, token, "/", int(SessionDuration.Seconds())))
	http.Redirect(w, r, a.baseURL.JoinPath("/").String(), http.StatusFound)
}

// fail returns to the sign-in page, which explains the reason.
func (a *Auth) fail(w http.ResponseWriter, r *http.Request, p *provider, reason string, err error) {
	slog.Warn("sign-in failed", "provider", p.Name, "reason", reason, "error", err)
	target := a.baseURL.JoinPath("/")
	target.RawQuery = url.Values{"sign_in_error": {reason}}.Encode()
	http.Redirect(w, r, target.String(), http.StatusFound)
}

func (a *Auth) cookie(name, value, path string, maxAge int) *http.Cookie {
	return &http.Cookie{
		Name:     name,
		Value:    value,
		Path:     path,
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
		c, err := r.Cookie(sessionCookie)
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
