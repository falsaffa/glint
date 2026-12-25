// Package scim is Glint's SCIM 2.0 server (RFC 7643 and 7644), through which
// an identity provider says who joined, changed, and left. Each provider has a
// token, and sees and changes only the people it manages. Glint never calls
// the provider.
package scim

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/falsaffa/glint/backend/internal/audit"
	"github.com/falsaffa/glint/backend/internal/idp"
	"github.com/falsaffa/glint/backend/internal/settings"
)

// Path is where SCIM is served.
const Path = "/scim/v2/"

const (
	userSchema     = "urn:ietf:params:scim:schemas:core:2.0:User"
	listSchema     = "urn:ietf:params:scim:api:messages:2.0:ListResponse"
	errorSchema    = "urn:ietf:params:scim:api:messages:2.0:Error"
	patchSchema    = "urn:ietf:params:scim:api:messages:2.0:PatchOp"
	configSchema   = "urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig"
	resourceSchema = "urn:ietf:params:scim:schemas:core:2.0:ResourceType"
	schemaSchema   = "urn:ietf:params:scim:schemas:core:2.0:Schema"
	// maxResults is the most users one list returns.
	maxResults = 200
	maxBytes   = 1 << 20
)

// Server answers SCIM requests.
type Server struct {
	pool      *pgxpool.Pool
	providers *idp.Store
	accounts  *settings.Store
	base      *url.URL
}

// New serves SCIM at baseURL's /scim/v2/.
func New(pool *pgxpool.Pool, providers *idp.Store, accounts *settings.Store, baseURL *url.URL) *Server {
	return &Server{pool: pool, providers: providers, accounts: accounts, base: baseURL.JoinPath("scim", "v2")}
}

type providerKey struct{}

func providerOf(ctx context.Context) string {
	id, _ := ctx.Value(providerKey{}).(string)
	return id
}

// Handler serves SCIM, for the provider whose token comes with each request.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET "+Path+"ServiceProviderConfig", s.serviceProviderConfig)
	mux.HandleFunc("GET "+Path+"ResourceTypes", s.resourceTypes)
	mux.HandleFunc("GET "+Path+"ResourceTypes/User", s.userResourceType)
	mux.HandleFunc("GET "+Path+"Schemas", s.schemas)
	mux.HandleFunc("GET "+Path+"Schemas/"+userSchema, s.userSchemaDoc)
	mux.HandleFunc("GET "+Path+"Users", s.listUsers)
	mux.HandleFunc("POST "+Path+"Users", s.createUser)
	mux.HandleFunc("GET "+Path+"Users/{id}", s.getUser)
	mux.HandleFunc("PUT "+Path+"Users/{id}", s.replaceUser)
	mux.HandleFunc("PATCH "+Path+"Users/{id}", s.patchUser)
	mux.HandleFunc("DELETE "+Path+"Users/{id}", s.deleteUser)
	mux.HandleFunc(Path, func(w http.ResponseWriter, _ *http.Request) {
		writeError(w, http.StatusNotFound, "", "Glint's SCIM has only Users.")
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		if !ok {
			w.Header().Set("WWW-Authenticate", `Bearer realm="Glint SCIM"`)
			writeError(w, http.StatusUnauthorized, "", "Send the SCIM token from Glint's Settings › Sign-in as a bearer token.")
			return
		}
		provider, err := s.providers.SCIMProvider(r.Context(), strings.TrimSpace(token))
		if errors.Is(err, idp.ErrNotFound) {
			// The token is never logged.
			slog.Warn("SCIM request refused", "reason", "unknown token")
			w.Header().Set("WWW-Authenticate", `Bearer realm="Glint SCIM", error="invalid_token"`)
			writeError(w, http.StatusUnauthorized, "", "Glint doesn't know this SCIM token. Make a new one in Settings › Sign-in.")
			return
		}
		if err != nil {
			slog.Error("check SCIM token", "error", err)
			writeError(w, http.StatusInternalServerError, "", "Something went wrong in Glint. Try again.")
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, maxBytes)
		by, err := s.actor(r.Context(), provider)
		if err != nil {
			slog.Error("name the provider of a SCIM request", "error", err)
			writeError(w, http.StatusInternalServerError, "", "Something went wrong in Glint. Try again.")
			return
		}
		ctx := audit.WithActor(r.Context(), audit.Actor{Kind: audit.IdentityProvider, ID: provider, Name: by.Name})
		mux.ServeHTTP(w, r.WithContext(context.WithValue(ctx, providerKey{}, provider)))
	})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/scim+json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}

// writeError answers with a SCIM error. scimType is one of RFC 7644's, or "".
func writeError(w http.ResponseWriter, status int, scimType, detail string) {
	body := map[string]any{"schemas": []string{errorSchema}, "status": strconv.Itoa(status), "detail": detail}
	if scimType != "" {
		body["scimType"] = scimType
	}
	writeJSON(w, status, body)
}

// fail answers with what went wrong, from the errors below.
func (s *Server) fail(w http.ResponseWriter, r *http.Request, err error) {
	var problem *scimError
	if errors.As(err, &problem) {
		if problem.record != "" {
			if err := s.providers.SetSCIMProblem(r.Context(), providerOf(r.Context()), problem.record); err != nil {
				slog.Error("record SCIM problem", "error", err)
			}
		}
		writeError(w, problem.status, problem.scimType, problem.detail)
		return
	}
	slog.Error("SCIM request failed", "provider", providerOf(r.Context()), "method", r.Method, "error", err)
	writeError(w, http.StatusInternalServerError, "", "Something went wrong in Glint. Try again.")
}

// scimError is a request Glint refuses, with what to tell the provider.
type scimError struct {
	status   int
	scimType string
	detail   string
	// record is shown in Settings › Sign-in, if set.
	record string
}

func (e *scimError) Error() string { return e.detail }

func invalid(detail string) error {
	return &scimError{status: http.StatusBadRequest, scimType: "invalidValue", detail: detail}
}

var errNotFound = &scimError{status: http.StatusNotFound, detail: "Glint has no such user for this provider."}

func (s *Server) serviceProviderConfig(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"schemas":          []string{configSchema},
		"documentationUri": "https://www.rfc-editor.org/rfc/rfc7644",
		"patch":            map[string]any{"supported": true},
		"bulk":             map[string]any{"supported": false, "maxOperations": 0, "maxPayloadSize": 0},
		"filter":           map[string]any{"supported": true, "maxResults": maxResults},
		"changePassword":   map[string]any{"supported": false},
		"sort":             map[string]any{"supported": false},
		"etag":             map[string]any{"supported": false},
		"authenticationSchemes": []map[string]any{{
			"type": "oauthbearertoken", "name": "Bearer token", "primary": true,
			"description": "The SCIM token from Glint's Settings › Sign-in.",
		}},
		"meta": map[string]any{"resourceType": "ServiceProviderConfig", "location": s.base.JoinPath("ServiceProviderConfig").String()},
	})
}

func (s *Server) userResource() map[string]any {
	return map[string]any{
		"schemas": []string{resourceSchema}, "id": "User", "name": "User", "endpoint": "/Users",
		"description": "A person who uses Glint", "schema": userSchema,
		"meta": map[string]any{"resourceType": "ResourceType", "location": s.base.JoinPath("ResourceTypes", "User").String()},
	}
}

func (s *Server) resourceTypes(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, list([]any{s.userResource()}, 1, 1))
}

func (s *Server) userResourceType(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.userResource())
}

func (s *Server) userSchemaBody() map[string]any {
	attribute := func(name, kind string, extra map[string]any) map[string]any {
		a := map[string]any{"name": name, "type": kind, "multiValued": false, "required": false, "caseExact": false,
			"mutability": "readWrite", "returned": "default", "uniqueness": "none"}
		for k, v := range extra {
			a[k] = v
		}
		return a
	}
	return map[string]any{
		"schemas": []string{schemaSchema}, "id": userSchema, "name": "User", "description": "A person who uses Glint",
		"attributes": []any{
			attribute("userName", "string", map[string]any{"required": true, "uniqueness": "server", "description": "Their email"}),
			attribute("displayName", "string", nil),
			attribute("name", "complex", map[string]any{"subAttributes": []any{
				attribute("formatted", "string", nil), attribute("givenName", "string", nil), attribute("familyName", "string", nil),
			}}),
			attribute("emails", "complex", map[string]any{"multiValued": true, "subAttributes": []any{
				attribute("value", "string", nil), attribute("type", "string", nil), attribute("primary", "boolean", nil),
			}}),
			attribute("active", "boolean", nil),
		},
		"meta": map[string]any{"resourceType": "Schema", "location": s.base.JoinPath("Schemas", userSchema).String()},
	}
}

func (s *Server) schemas(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, list([]any{s.userSchemaBody()}, 1, 1))
}

func (s *Server) userSchemaDoc(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.userSchemaBody())
}

func list(resources []any, total, start int) map[string]any {
	if resources == nil {
		resources = []any{}
	}
	return map[string]any{
		"schemas": []string{listSchema}, "totalResults": total, "startIndex": start,
		"itemsPerPage": len(resources), "Resources": resources,
	}
}
