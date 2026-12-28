// Package server exposes Glint's API and website over HTTP.
package server

import (
	"io/fs"
	"net/http"
	"net/netip"
	"path"
	"strings"
	"time"

	"connectrpc.com/connect"

	"github.com/falsaffa/glint/backend/gen/glint/v1/glintv1connect"
	"github.com/falsaffa/glint/backend/internal/appauth"
	"github.com/falsaffa/glint/backend/internal/audit"
	"github.com/falsaffa/glint/backend/internal/auditlog"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/bookmarks"
	"github.com/falsaffa/glint/backend/internal/charts"
	"github.com/falsaffa/glint/backend/internal/connections"
	"github.com/falsaffa/glint/backend/internal/content"
	"github.com/falsaffa/glint/backend/internal/contexts"
	"github.com/falsaffa/glint/backend/internal/dashboards"
	"github.com/falsaffa/glint/backend/internal/documents"
	"github.com/falsaffa/glint/backend/internal/email"
	"github.com/falsaffa/glint/backend/internal/folders"
	"github.com/falsaffa/glint/backend/internal/idp"
	"github.com/falsaffa/glint/backend/internal/images"
	"github.com/falsaffa/glint/backend/internal/mcpserver"
	"github.com/falsaffa/glint/backend/internal/notifications"
	"github.com/falsaffa/glint/backend/internal/scim"
	"github.com/falsaffa/glint/backend/internal/search"
	"github.com/falsaffa/glint/backend/internal/settings"
)

// Services implement the API. Tests can leave out those they don't use.
type Services struct {
	Connections *connections.Service
	Folders     *folders.Service
	Charts      *charts.Service
	Dashboards  *dashboards.Service
	Documents   *documents.Service
	// Apps authorizes AI apps, for the MCP server.
	Apps     *appauth.Server
	Settings *settings.Service
	// IdentityProviders are set up in Settings › Sign-in.
	IdentityProviders *idp.Service
	// Email is set up in Settings › Email.
	Email *email.Service
	// SCIM is how identity providers say who joined, changed, and left.
	SCIM      *scim.Server
	Content   *content.Service
	Bookmarks *bookmarks.Service
	Search    *search.Service
	// Context is what the organization's words mean.
	Context       *contexts.Service
	Notifications *notifications.Service
	// AuditLog is who did what, for admins.
	AuditLog *auditlog.Service
	// Images are the pictures in documents, served at /images/{id}.
	Images *images.Images
}

// maxRequestBytes is far more than any real query needs.
const maxRequestBytes = 1 << 20

// methods serves every API method, for a user that is already in the request's
// context. Never serve it without a check in front.
func methods(a *auth.Auth, services Services, database, queue Check) http.Handler {
	rpc := http.NewServeMux()
	limit := connect.WithHandlerOptions(connect.WithReadMaxBytes(maxRequestBytes), replacedFields)
	rpc.Handle(glintv1connect.NewSessionServiceHandler(&auth.SessionService{Auth: a}, limit))
	rpc.Handle(glintv1connect.NewAccountServiceHandler(&auth.AccountService{Store: a.Store()}, limit))
	rpc.Handle(glintv1connect.NewAppServiceHandler(&appauth.Service{Server: services.Apps}, limit))
	conns := services.Connections
	rpc.Handle(glintv1connect.NewConnectionServiceHandler(conns, limit))
	rpc.Handle(glintv1connect.NewSchemaServiceHandler(conns, limit))
	rpc.Handle(glintv1connect.NewQueryServiceHandler(conns, limit))
	rpc.Handle(glintv1connect.NewFilterServiceHandler(conns, limit))
	rpc.Handle(glintv1connect.NewFolderServiceHandler(services.Folders, limit))
	rpc.Handle(glintv1connect.NewChartServiceHandler(services.Charts, limit))
	rpc.Handle(glintv1connect.NewDashboardServiceHandler(services.Dashboards, limit))
	// AI apps send images in the request.
	rpc.Handle(glintv1connect.NewDocumentServiceHandler(services.Documents, connect.WithReadMaxBytes(documents.MaxRequestBytes), replacedFields))
	rpc.Handle(glintv1connect.NewSettingsServiceHandler(services.Settings, limit))
	rpc.Handle(glintv1connect.NewIdentityProviderServiceHandler(services.IdentityProviders, limit))
	rpc.Handle(glintv1connect.NewEmailServiceHandler(services.Email, limit))
	rpc.Handle(glintv1connect.NewBookmarkServiceHandler(services.Bookmarks, limit))
	rpc.Handle(glintv1connect.NewSearchServiceHandler(services.Search, limit))
	rpc.Handle(glintv1connect.NewContextServiceHandler(services.Context, limit))
	rpc.Handle(glintv1connect.NewMetricServiceHandler(services.Context, limit))
	rpc.Handle(glintv1connect.NewSuggestionServiceHandler(services.Context, limit))
	rpc.Handle(glintv1connect.NewNotificationServiceHandler(services.Notifications, limit))
	rpc.Handle(glintv1connect.NewAuditServiceHandler(services.AuditLog, limit))
	rpc.Handle(glintv1connect.NewContentServiceHandler(services.Content, limit))
	rpc.Handle(glintv1connect.NewStatusServiceHandler(&statusService{database: database, queue: queue, images: services.Images}, limit))
	return rpc
}

// MCP serves AI apps at services.Apps.MCPAddress. Its tools call the same
// methods as API, and need an access token in place of a session. While an
// admin has it off, it refuses every request. chartView is the page that draws
// charts in AI apps, from ChartView, or empty without one.
func MCP(a *auth.Auth, services Services, chartView string, database, queue Check) (http.Handler, error) {
	apps := services.Apps
	return mcpserver.New(methods(a, services, database, queue), apps, apps.MCPAddress(), services.Settings.Store.MCPEnabled, chartView)
}

// ChartView reads the page that draws charts in AI apps from the built website.
// It's served over MCP only: on the website, /mcp/ belongs to MCP itself.
func ChartView(web fs.FS) (string, error) {
	page, err := fs.ReadFile(web, "mcp/chart.html")
	return string(page), err
}

// API serves ConnectRPC, gRPC, and gRPC-Web, plus sign-in and a health check.
func API(a *auth.Auth, services Services, database, queue Check) *http.ServeMux {
	mux := http.NewServeMux()
	// Every method needs a session.
	mux.Handle("/", a.Require(methods(a, services, database, queue)))
	a.Register(mux)
	if services.Apps != nil {
		services.Apps.Register(mux)
	}
	// It needs a provider's SCIM token instead of a session.
	if services.SCIM != nil {
		mux.Handle(scim.Path, services.SCIM.Handler())
	}
	if services.Images != nil {
		// Signed out, an image is as missing as one that doesn't exist, so these
		// check the session themselves.
		files := a.WithSession(services.Images.Handler())
		mux.Handle("/images", files)
		mux.Handle("/images/", files)
	}
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		if !passes(r.Context(), "database", database) || !passes(r.Context(), "queue", queue) ||
			services.Images.Available() && !passes(r.Context(), "image bucket", services.Images.Bucket.Ping) {
			http.Error(w, "unhealthy", http.StatusServiceUnavailable)
			return
		}
		w.Write([]byte("ok"))
	})
	return mux
}

// WithWebsite serves the built website alongside the API, so the browser uses
// a single origin, and alongside MCP, so Glint needs only one public port.
// Unknown paths get index.html, which handles routing itself.
//
// MCP takes only its own tokens, never the website's session, so sharing an
// origin with the website gives a page nothing it couldn't do already.
//
// imageOrigin is where browsers reach the image bucket, which pages may load
// images from and send them to, or empty without one.
func WithWebsite(api, mcp http.Handler, web fs.FS, imageOrigin string) http.Handler {
	files := http.FileServerFS(web)
	site := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/glint.") || strings.HasPrefix(r.URL.Path, "/auth/") || r.URL.Path == "/healthz" ||
			r.URL.Path == "/images" || strings.HasPrefix(r.URL.Path, "/images/") ||
			r.URL.Path == appauth.MetadataPath || r.URL.Path == appauth.TokenPath || strings.HasPrefix(r.URL.Path, scim.Path) {
			api.ServeHTTP(w, r)
			return
		}
		if mcpserver.Serves(r.URL.Path) {
			mcp.ServeHTTP(w, r)
			return
		}
		name := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
		if strings.HasPrefix(name, "assets/") {
			// Vite puts a content hash in these names.
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		} else {
			w.Header().Set("Cache-Control", "no-cache")
			if info, err := fs.Stat(web, name); err != nil || info.IsDir() {
				http.ServeFileFS(w, r, web, "index.html")
				return
			}
		}
		files.ServeHTTP(w, r)
	})
	return withSecurityHeaders(site, web, imageOrigin)
}

// New returns an HTTP server that also accepts HTTP/2 without TLS, which gRPC
// clients need. proxies are those in front of Glint, whose word is taken for
// where a request came from.
func New(addr string, handler http.Handler, proxies ...netip.Prefix) *http.Server {
	var protocols http.Protocols
	protocols.SetHTTP1(true)
	protocols.SetUnencryptedHTTP2(true)
	return &http.Server{
		Addr:              addr,
		Handler:           audit.Requests(handler, proxies),
		Protocols:         &protocols,
		ReadHeaderTimeout: 10 * time.Second,
	}
}
