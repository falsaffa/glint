package mcpserver

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"slices"
	"strings"

	sdkauth "github.com/modelcontextprotocol/go-sdk/auth"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/modelcontextprotocol/go-sdk/oauthex"

	"github.com/falsaffa/glint/backend/internal/appauth"
	"github.com/falsaffa/glint/backend/internal/audit"
	"github.com/falsaffa/glint/backend/internal/auth"
)

// What an access token allows.
const (
	scopeRead     = appauth.ScopeRead
	scopeChange   = appauth.ScopeChange
	scopeRemember = appauth.ScopeRemember
	scopeReview   = appauth.ScopeReview
	allScopes     = scopeRead + " " + scopeChange + " " + scopeRemember + " " + scopeReview
)

const (
	// Path is where apps reach the MCP server.
	Path = "/mcp"
	// MetadataPath is where apps look up who can give them access (RFC 9728),
	// alone or with Path after it.
	MetadataPath = "/.well-known/oauth-protected-resource"
)

// Serves reports whether an address is the MCP server's, for a port that it
// shares with the website.
func Serves(path string) bool {
	return path == Path || strings.HasPrefix(path, Path+"/") ||
		path == MetadataPath || strings.HasPrefix(path, MetadataPath+"/")
}

// What a token says besides its permissions.
const userKey, appKey, unnamedKey, originKey = "user", "app", "unnamed", "origin"

// access checks tokens, which Glint gave the app after the person approved it.
type access struct {
	apps    *appauth.Server
	address *url.URL
}

func (a *access) at(path string) string {
	return a.address.Scheme + "://" + a.address.Host + path
}

func (a *access) metadata() http.Handler {
	return sdkauth.ProtectedResourceMetadataHandler(&oauthex.ProtectedResourceMetadata{
		Resource:               a.at(Path),
		ResourceName:           "Glint",
		AuthorizationServers:   []string{a.apps.Issuer()},
		ScopesSupported:        strings.Fields(allScopes),
		BearerMethodsSupported: []string{"header"},
	})
}

// require rejects requests without a valid token, and says where to get one.
func (a *access) require(next http.Handler) http.Handler {
	verify := func(ctx context.Context, raw string, r *http.Request) (*sdkauth.TokenInfo, error) {
		token, err := a.apps.Check(ctx, raw)
		if errors.Is(err, appauth.ErrInvalidToken) {
			return nil, sdkauth.ErrInvalidToken
		}
		if err != nil {
			slog.Error("access token check failed", "error", err)
			return nil, errors.New("couldn't check the access token")
		}
		info := &sdkauth.TokenInfo{Scopes: token.Scopes, Expiration: token.ExpiresAt}
		if token.User != nil {
			// For the audit log. Tool calls don't have the request's context.
			from := audit.OriginOf(r.Context())
			if from.App = token.App; from.App == "" {
				from.App = "An AI app"
			}
			// Someone who's no longer an admin has apps that no longer review.
			if token.User.Role != auth.RoleAdmin {
				info.Scopes = slices.DeleteFunc(slices.Clone(info.Scopes), func(scope string) bool { return scope == scopeReview })
			}
			info.UserID, info.Extra = token.User.ID, map[string]any{userKey: *token.User, appKey: token.App, originKey: from}
			if token.Local {
				info.Extra[unnamedKey] = token.Connection
			}
		}
		return info, nil
	}
	// Its Scopes option isn't used, since a token would then need all of them.
	check := sdkauth.RequireBearerToken(verify, &sdkauth.RequireBearerTokenOptions{
		ResourceMetadataURL: a.at(MetadataPath + Path),
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Only refusals go through scopeHint.
		check(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
			if !slices.Contains(sdkauth.TokenInfoFromContext(r.Context()).Scopes, scopeRead) {
				w.Header().Set("WWW-Authenticate",
					fmt.Sprintf("Bearer error=%q, resource_metadata=%q, scope=%q", "insufficient_scope", a.at(MetadataPath+Path), allScopes))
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

// learnName keeps what an app on someone's own computer calls itself. It says
// so when it starts, or with every request in newer versions of MCP.
func (a *access) learnName(next mcp.MethodHandler) mcp.MethodHandler {
	return func(ctx context.Context, method string, req mcp.Request) (mcp.Result, error) {
		var info *mcp.Implementation
		if params, ok := req.GetParams().(*mcp.InitializeParams); ok && params != nil {
			info = params.ClientInfo
		} else if says, ok := req.(interface{ ClientInfo() *mcp.Implementation }); ok {
			info = says.ClientInfo()
		}
		if extra := req.GetExtra(); info != nil && extra != nil && extra.TokenInfo != nil {
			connection, _ := extra.TokenInfo.Extra[unnamedKey].(string)
			known, _ := extra.TokenInfo.Extra[appKey].(string)
			name := cmp.Or(info.Title, info.Name)
			if connection != "" && name != known {
				if err := a.apps.Name(ctx, connection, name); err != nil {
					slog.Warn("couldn't keep an app's name", "error", err)
				}
			}
		}
		return next(ctx, method, req)
	}
}

func allows(token *sdkauth.TokenInfo, scope string) bool {
	return token != nil && slices.Contains(token.Scopes, scope)
}

// userOf is whom a token acts as, and through which app.
func userOf(token *sdkauth.TokenInfo) (user auth.User, app string, ok bool) {
	if token == nil {
		return auth.User{}, "", false
	}
	user, ok = token.Extra[userKey].(auth.User)
	app, _ = token.Extra[appKey].(string)
	return user, app, ok && user.ID != ""
}

// originOf is where a tool call came from, and the app that made it.
func originOf(token *sdkauth.TokenInfo) audit.Origin {
	from, _ := token.Extra[originKey].(audit.Origin)
	return from
}
