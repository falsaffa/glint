// Package appauth is the OAuth 2.1 authorization server for AI apps. People
// approve an app in Glint, which gives it a code, and the app trades the code
// for tokens that let it use Glint's MCP server as them.
//
// Tokens are opaque and stored only as hashes. Codes need PKCE and last a
// minute, access tokens last an hour, and refresh tokens last 30 days and
// change each time they're used. Disconnecting an app ends its access at once.
package appauth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/falsaffa/glint/backend/internal/auth"
)

const (
	codeDuration = time.Minute
	// AccessDuration is how long an access token works.
	AccessDuration = time.Hour
	// RefreshDuration is how long a refresh token works, if it isn't used.
	RefreshDuration = 30 * 24 * time.Hour
)

// What an app may do.
const (
	ScopeRead   = "read"
	ScopeChange = "change"
	// ScopeRemember lets an app keep what the person tells it, in their own
	// context, and suggest changes to the organization's.
	ScopeRemember = "remember"
	// ScopeReview lets an app decide on suggestions for the organization's
	// context, as an admin. Without one, a token doesn't have it.
	ScopeReview = "review"
)

// MetadataPath is where apps find out how to get access (RFC 8414).
const MetadataPath = "/.well-known/oauth-authorization-server"

// TokenPath is where apps trade a code or refresh token for tokens.
const TokenPath = "/apps/token"

// authorizePath is the website's page where people approve an app.
const authorizePath = "/apps/authorize"

// maxName is the most characters kept of an app's name for itself.
const maxName = 60

// maxTokenRequest is far more than any token request.
const maxTokenRequest = 16 << 10

// Server is the authorization server.
type Server struct {
	pool *pgxpool.Pool
	// issuer is the address people open Glint at, which approves apps.
	issuer *url.URL
	// mcp is the address AI apps reach the MCP server at, without a path.
	mcp *url.URL
	// apps are the metadata documents of the apps that may ask for access.
	apps []string
	// enabled says whether an admin has AI apps on.
	enabled func(context.Context) (bool, error)
	// documents fetches metadata documents.
	documents *http.Client
}

// New returns the authorization server for the MCP server at mcp, run by the
// Glint at issuer. apps is the allowlist of metadata documents.
func New(pool *pgxpool.Pool, issuer, mcp *url.URL, apps []string, enabled func(context.Context) (bool, error)) *Server {
	return &Server{pool: pool, issuer: issuer, mcp: mcp, apps: apps, enabled: enabled, documents: documentClient()}
}

// Issuer is the authorization server's identifier: Glint's own address.
func (s *Server) Issuer() string {
	return strings.TrimSuffix(s.issuer.String(), "/")
}

// MCPAddress is where AI apps reach the MCP server, without a path.
func (s *Server) MCPAddress() *url.URL { return s.mcp }

// Resource is the MCP server, the only one Glint's tokens are for.
func (s *Server) Resource() string {
	return s.mcp.JoinPath("mcp").String()
}

func (s *Server) at(path string) string {
	return s.issuer.JoinPath(path).String()
}

// Register adds the endpoints apps call, which work without a session.
func (s *Server) Register(mux *http.ServeMux) {
	mux.HandleFunc("GET "+MetadataPath, s.metadata)
	mux.HandleFunc("POST "+TokenPath, s.token)
	mux.HandleFunc("OPTIONS "+TokenPath, allowApps)
	mux.HandleFunc("OPTIONS "+MetadataPath, allowApps)
}

// allowApps lets apps that run in a browser call these endpoints. They carry
// no cookies, so this gives a page on another origin nothing it couldn't do
// itself.
func allowApps(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Access-Control-Allow-Methods", "GET, POST")
	w.Header().Set("Access-Control-Allow-Headers", "Content-Type, MCP-Protocol-Version")
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) metadata(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Access-Control-Allow-Origin", "*")
	writeJSON(w, http.StatusOK, map[string]any{
		"issuer":                                         s.Issuer(),
		"authorization_endpoint":                         s.at(authorizePath),
		"token_endpoint":                                 s.at(TokenPath),
		"response_types_supported":                       []string{"code"},
		"grant_types_supported":                          []string{"authorization_code", "refresh_token"},
		"code_challenge_methods_supported":               []string{"S256"},
		"token_endpoint_auth_methods_supported":          []string{"none"},
		"scopes_supported":                               []string{ScopeRead, ScopeChange, ScopeRemember, ScopeReview},
		"client_id_metadata_document_supported":          true,
		"authorization_response_iss_parameter_supported": true,
	})
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(value)
}

// tokenError answers a token request as OAuth says (RFC 6749, 5.2).
func tokenError(w http.ResponseWriter, code, description string) {
	status := http.StatusBadRequest
	if code == "server_error" {
		status = http.StatusInternalServerError
	}
	writeJSON(w, status, map[string]string{"error": code, "error_description": description})
}

// errInvalidGrant means a code or refresh token doesn't work, or isn't the app's.
var errInvalidGrant = errors.New("invalid grant")

func (s *Server) token(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Access-Control-Allow-Origin", "*")
	r.Body = http.MaxBytesReader(w, r.Body, maxTokenRequest)
	if err := r.ParseForm(); err != nil {
		tokenError(w, "invalid_request", "The request isn't a form.")
		return
	}
	form := r.PostForm
	if resource := form.Get("resource"); resource != "" && resource != s.Resource() {
		tokenError(w, "invalid_target", "Glint gives tokens only for its own MCP server.")
		return
	}
	var (
		tokens tokenSet
		err    error
	)
	switch form.Get("grant_type") {
	case "authorization_code":
		tokens, err = s.redeemCode(r.Context(), form.Get("code"), form.Get("client_id"), form.Get("redirect_uri"), form.Get("code_verifier"))
	case "refresh_token":
		tokens, err = s.refresh(r.Context(), form.Get("refresh_token"), form.Get("client_id"))
	default:
		tokenError(w, "unsupported_grant_type", "Glint takes codes and refresh tokens.")
		return
	}
	if errors.Is(err, errInvalidGrant) {
		tokenError(w, "invalid_grant", "The code or refresh token doesn't work. Connect the app again.")
		return
	}
	if err != nil {
		slog.Error("giving an app tokens failed", "error", err)
		tokenError(w, "server_error", "Something went wrong in Glint. Try again.")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"access_token":  tokens.access,
		"token_type":    "Bearer",
		"expires_in":    int(AccessDuration.Seconds()),
		"refresh_token": tokens.refresh,
		"scope":         strings.Join(tokens.scopes, " "),
	})
}

type tokenSet struct {
	access, refresh string
	scopes          []string
}

// stored is a code or refresh token as Glint keeps it, with its grant.
type stored struct {
	grantID, clientID     string
	challenge, redirect   *string
	expires               time.Time
	used, userDeactivated bool
	scopes                []string
}

// take finds a code or refresh token of kind and uses it up. A second use
// means someone else may have it, so the whole grant ends.
func take(ctx context.Context, tx pgx.Tx, raw, kind, clientID string) (stored, error) {
	if raw == "" || len(raw) > 100 {
		return stored{}, errInvalidGrant
	}
	var t stored
	err := tx.QueryRow(ctx, `
		SELECT t.grant_id, g.client_id, t.code_challenge, t.redirect_uri, t.expires_at, t.used_at IS NOT NULL,
			u.deactivated_at IS NOT NULL, t.scopes
		FROM app_tokens t JOIN app_grants g ON g.id = t.grant_id JOIN users u ON u.id = g.user_id
		WHERE t.token_hash = $1 AND t.kind = $2
		FOR UPDATE OF t`, hash(raw), kind,
	).Scan(&t.grantID, &t.clientID, &t.challenge, &t.redirect, &t.expires, &t.used, &t.userDeactivated, &t.scopes)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return stored{}, errInvalidGrant
	case err != nil:
		return stored{}, err
	case t.used:
		slog.Warn("an app's code or refresh token was used twice, so its access ends", "kind", kind)
		if _, err := tx.Exec(ctx, `DELETE FROM app_grants WHERE id = $1`, t.grantID); err != nil {
			return stored{}, err
		}
		return stored{}, errReused
	case !t.expires.After(time.Now()), t.userDeactivated,
		subtle.ConstantTimeCompare([]byte(t.clientID), []byte(clientID)) != 1:
		return stored{}, errInvalidGrant
	}
	_, err = tx.Exec(ctx, `UPDATE app_tokens SET used_at = now() WHERE token_hash = $1`, hash(raw))
	return t, err
}

// errReused is errInvalidGrant, after ending the grant, which must be saved.
var errReused = fmt.Errorf("used twice: %w", errInvalidGrant)

// inTx runs f in a transaction. If f returns errReused, the transaction is
// still committed, so that the grant stays ended.
func (s *Server) inTx(ctx context.Context, f func(pgx.Tx) error) error {
	var reused bool
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		err := f(tx)
		if errors.Is(err, errReused) {
			reused = true
			return nil
		}
		return err
	})
	if err == nil && reused {
		return errReused
	}
	return err
}

func (s *Server) redeemCode(ctx context.Context, code, clientID, redirect, verifier string) (tokenSet, error) {
	var tokens tokenSet
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		t, err := take(ctx, tx, code, "code", clientID)
		if err != nil {
			return err
		}
		// RFC 7636: the verifier is 43 to 128 characters.
		sum := sha256.Sum256([]byte(verifier))
		if len(verifier) < 43 || len(verifier) > 128 ||
			subtle.ConstantTimeCompare([]byte(base64.RawURLEncoding.EncodeToString(sum[:])), []byte(*t.challenge)) != 1 ||
			subtle.ConstantTimeCompare([]byte(redirect), []byte(*t.redirect)) != 1 {
			return errInvalidGrant
		}
		tokens, err = issue(ctx, tx, t.grantID, t.scopes)
		return err
	})
	return tokens, err
}

func (s *Server) refresh(ctx context.Context, refresh, clientID string) (tokenSet, error) {
	var tokens tokenSet
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		t, err := take(ctx, tx, refresh, "refresh", clientID)
		if err != nil {
			return err
		}
		tokens, err = issue(ctx, tx, t.grantID, t.scopes)
		return err
	})
	return tokens, err
}

// issue saves a new access token and refresh token for a grant.
func issue(ctx context.Context, tx pgx.Tx, grantID string, scopes []string) (tokenSet, error) {
	// A good time to clear out old ones.
	if _, err := tx.Exec(ctx, `DELETE FROM app_tokens WHERE expires_at <= now()`); err != nil {
		return tokenSet{}, err
	}
	tokens := tokenSet{access: newToken(), refresh: newToken(), scopes: scopes}
	_, err := tx.Exec(ctx, `
		INSERT INTO app_tokens (token_hash, kind, grant_id, scopes, expires_at)
		VALUES ($1, 'access', $3, $4, $5), ($2, 'refresh', $3, $4, $6)`,
		hash(tokens.access), hash(tokens.refresh), grantID, scopes, time.Now().Add(AccessDuration), time.Now().Add(RefreshDuration))
	if err != nil {
		return tokenSet{}, fmt.Errorf("save tokens: %w", err)
	}
	// Nothing brings back a connection without any, whose app was never
	// finished connecting, or wasn't used for as long as a refresh token works.
	if _, err := tx.Exec(ctx, `DELETE FROM app_grants g WHERE NOT EXISTS (SELECT 1 FROM app_tokens t WHERE t.grant_id = g.id)`); err != nil {
		return tokenSet{}, fmt.Errorf("remove ended connections: %w", err)
	}
	return tokens, nil
}

// Access is what an access token lets an app do.
type Access struct {
	// User is who the app acts as. It's nil if they're deactivated.
	User *auth.User
	// App is what the app calls itself.
	App string
	// Connection is the approval that the token came from.
	Connection string
	// Local is whether it's an app on someone's own computer. They all have one
	// client ID, so what each is called is known only once it says so.
	Local     bool
	Scopes    []string
	ExpiresAt time.Time
}

// ErrInvalidToken means an access token is unknown, expired, or for an app
// that was disconnected.
var ErrInvalidToken = errors.New("invalid access token")

// Check returns what an access token allows. The person's role and access are
// what they are now, whatever they were when they approved the app.
func (s *Server) Check(ctx context.Context, raw string) (Access, error) {
	if raw == "" || len(raw) > 100 {
		return Access{}, ErrInvalidToken
	}
	var (
		a           Access
		u           auth.User
		clientID    string
		deactivated bool
		lastUsed    *time.Time
	)
	err := s.pool.QueryRow(ctx, `
		SELECT g.id, g.client_id, g.client_name, t.scopes, t.expires_at, g.last_used_at, u.id, u.email, u.name, u.role, u.deactivated_at IS NOT NULL
		FROM app_tokens t JOIN app_grants g ON g.id = t.grant_id JOIN users u ON u.id = g.user_id
		WHERE t.token_hash = $1 AND t.kind = 'access' AND t.expires_at > now()`, hash(raw),
	).Scan(&a.Connection, &clientID, &a.App, &a.Scopes, &a.ExpiresAt, &lastUsed, &u.ID, &u.Email, &u.Name, &u.Role, &deactivated)
	if errors.Is(err, pgx.ErrNoRows) {
		return Access{}, ErrInvalidToken
	}
	if err != nil {
		return Access{}, fmt.Errorf("check access token: %w", err)
	}
	a.Local = clientID == LocalClientID
	if !deactivated {
		a.User = &u
	}
	// Connected apps shows when each was last used, to the minute.
	if lastUsed == nil || time.Since(*lastUsed) > time.Minute {
		if _, err := s.pool.Exec(ctx, `UPDATE app_grants SET last_used_at = now() WHERE id = $1`, a.Connection); err != nil {
			slog.Warn("couldn't note when an app was used", "error", err)
		}
	}
	return a, nil
}

// Name keeps what an app on someone's own computer calls itself, such as Claude
// Code, to tell it from others there. Other apps have the name in their
// metadata document, and keep it.
func (s *Server) Name(ctx context.Context, connection, name string) error {
	name = strings.Join(strings.Fields(strings.Map(func(r rune) rune {
		if unicode.IsPrint(r) {
			return r
		}
		return ' '
	}, name)), " ")
	if letters := []rune(name); len(letters) > maxName {
		name = string(letters[:maxName])
	}
	if name == "" {
		return nil
	}
	_, err := s.pool.Exec(ctx, `UPDATE app_grants SET client_name = $2 WHERE id = $1 AND client_id = $3 AND client_name <> $2`, connection, name, LocalClientID)
	return err
}

func newToken() string {
	return rand.Text() + rand.Text()
}

func hash(token string) []byte {
	sum := sha256.Sum256([]byte(token))
	return sum[:]
}
