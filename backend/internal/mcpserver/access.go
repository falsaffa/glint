package mcpserver

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"slices"

	sdkauth "github.com/modelcontextprotocol/go-sdk/auth"
	"github.com/modelcontextprotocol/go-sdk/oauthex"

	"github.com/falsaffa/glint/backend/internal/auth"
)

// What an access token allows. scripts/register-mcp.sh tells PocketID about these.
const (
	scopeRead   = "read"
	scopeChange = "change"
	allScopes   = scopeRead + " " + scopeChange
)

// metadataPath is where apps look up who can give them access (RFC 9728).
const metadataPath = "/.well-known/oauth-protected-resource"

const userKey = "user"

// access checks tokens. The sign-in provider issues them, after asking the
// user, so Glint has no part in how apps get one.
type access struct {
	auth    *auth.Auth
	address *url.URL
}

func (a *access) at(path string) string {
	return a.address.Scheme + "://" + a.address.Host + path
}

func (a *access) metadata() http.Handler {
	return sdkauth.ProtectedResourceMetadataHandler(&oauthex.ProtectedResourceMetadata{
		Resource:               a.at("/mcp"),
		ResourceName:           "Glint",
		AuthorizationServers:   a.auth.AppIssuers(),
		ScopesSupported:        []string{scopeRead, scopeChange},
		BearerMethodsSupported: []string{"header"},
	})
}

// require rejects requests without a valid token, and says where to get one.
func (a *access) require(next http.Handler) http.Handler {
	verify := func(ctx context.Context, raw string, _ *http.Request) (*sdkauth.TokenInfo, error) {
		token, err := a.auth.CheckAppToken(ctx, raw, a.at("/mcp"))
		if errors.Is(err, auth.ErrNoSession) {
			return nil, sdkauth.ErrInvalidToken
		}
		if err != nil {
			slog.Error("access token check failed", "error", err)
			return nil, errors.New("couldn't check the access token")
		}
		info := &sdkauth.TokenInfo{Scopes: token.Scopes, Expiration: token.ExpiresAt}
		if token.User != nil {
			info.UserID, info.Extra = token.User.ID, map[string]any{userKey: *token.User}
		}
		return info, nil
	}
	// Its Scopes option isn't used, since a token would then need all of them.
	check := sdkauth.RequireBearerToken(verify, &sdkauth.RequireBearerTokenOptions{
		ResourceMetadataURL: a.at(metadataPath + "/mcp"),
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Only refusals go through scopeHint.
		check(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
			if !slices.Contains(sdkauth.TokenInfoFromContext(r.Context()).Scopes, scopeRead) {
				w.Header().Set("WWW-Authenticate",
					fmt.Sprintf("Bearer error=%q, resource_metadata=%q, scope=%q", "insufficient_scope", a.at(metadataPath+"/mcp"), allScopes))
				http.Error(w, "insufficient scope", http.StatusForbidden)
				return
			}
			next.ServeHTTP(w, r)
		})).ServeHTTP(scopeHint{w}, r)
	})
}

// scopeHint adds to a refusal which permissions to ask for. Apps may ask for
// only what it names, so it names them all, and the person chooses.
type scopeHint struct{ http.ResponseWriter }

func (h scopeHint) WriteHeader(status int) {
	if challenge := h.Header().Get("WWW-Authenticate"); challenge != "" {
		h.Header().Set("WWW-Authenticate", fmt.Sprintf("%s, scope=%q", challenge, allScopes))
	}
	h.ResponseWriter.WriteHeader(status)
}

// whileEnabled refuses everything unless AI apps are turned on. It isn't a 401,
// which would make apps ask the user to sign in again.
func whileEnabled(enabled func(context.Context) (bool, error), next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		on, err := enabled(r.Context())
		if err != nil {
			slog.Error("couldn't check whether AI apps are on", "error", err)
			http.Error(w, "something went wrong in Glint", http.StatusInternalServerError)
			return
		}
		if !on {
			http.Error(w, "An admin has turned off AI apps in this Glint.", http.StatusForbidden)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func canChange(token *sdkauth.TokenInfo) bool {
	return token != nil && slices.Contains(token.Scopes, scopeChange)
}

func userOf(token *sdkauth.TokenInfo) (auth.User, bool) {
	if token == nil {
		return auth.User{}, false
	}
	user, ok := token.Extra[userKey].(auth.User)
	return user, ok && user.ID != ""
}
