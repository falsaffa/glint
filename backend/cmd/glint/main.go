// Command glint runs the Glint server.
//
// With a command, it does that instead:
//
//	glint setup-link            prints the link that sets up a new Glint
//	glint sign-in-link <email>  prints a link that lets an Admin add a passkey
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/mail"
	"net/url"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"
	// Time zones for filters, whatever the machine has installed.
	_ "time/tzdata"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/falsaffa/glint/backend/internal/appauth"
	"github.com/falsaffa/glint/backend/internal/audit"
	"github.com/falsaffa/glint/backend/internal/auditlog"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/bookmarks"
	"github.com/falsaffa/glint/backend/internal/charts"
	"github.com/falsaffa/glint/backend/internal/config"
	"github.com/falsaffa/glint/backend/internal/connections"
	"github.com/falsaffa/glint/backend/internal/content"
	"github.com/falsaffa/glint/backend/internal/contexts"
	"github.com/falsaffa/glint/backend/internal/dashboards"
	"github.com/falsaffa/glint/backend/internal/database"
	"github.com/falsaffa/glint/backend/internal/documents"
	"github.com/falsaffa/glint/backend/internal/email"
	"github.com/falsaffa/glint/backend/internal/filters"
	"github.com/falsaffa/glint/backend/internal/folders"
	"github.com/falsaffa/glint/backend/internal/idp"
	"github.com/falsaffa/glint/backend/internal/images"
	"github.com/falsaffa/glint/backend/internal/notifications"
	"github.com/falsaffa/glint/backend/internal/queue"
	"github.com/falsaffa/glint/backend/internal/scim"
	"github.com/falsaffa/glint/backend/internal/search"
	"github.com/falsaffa/glint/backend/internal/secret"
	"github.com/falsaffa/glint/backend/internal/server"
	"github.com/falsaffa/glint/backend/internal/settings"
	"github.com/falsaffa/glint/backend/migrations"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if len(os.Args) > 1 {
		if err := command(ctx, os.Args[1:]); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	if err := run(ctx); err != nil {
		slog.Error("glint stopped", "error", err)
		os.Exit(1)
	}
}

const usage = `usage:
  glint                       run the server
  glint setup-link            print the link that sets up a new Glint
  glint sign-in-link <email>  print a link that lets an Admin add a way to sign in`

// message is an error to show a person as it is, in sentences.
type message string

func (m message) Error() string { return string(m) }

// command runs one of the commands that help set up or recover a Glint. It
// prints links on standard output, never in the log.
func command(ctx context.Context, args []string) error {
	if args[0] != "setup-link" && args[0] != "sign-in-link" {
		return errors.New(usage)
	}
	cfg, err := config.Load(os.Getenv)
	if err != nil {
		return err
	}
	pool, err := database.Open(ctx, cfg.DatabaseURL, cfg.DatabasePassword)
	if err != nil {
		return err
	}
	defer pool.Close()
	if _, err := database.Migrate(ctx, pool, migrations.FS); err != nil {
		return err
	}
	// The audit log says who made a link, and this is as much as Glint knows.
	ctx = audit.WithActor(ctx, audit.Actor{Kind: audit.Command, Name: "The glint command"})
	store := auth.NewStore(pool)
	switch {
	case args[0] == "setup-link" && len(args) == 1:
		token, err := store.CreateSetupLink(ctx)
		if errors.Is(err, auth.ErrSetUp) {
			return message("Glint is set up already. To get an Admin back in, run: glint sign-in-link <their email>")
		}
		if err != nil {
			return err
		}
		fmt.Printf("Open this link to set up Glint. It works once, for an hour:\n\n%s\n", cfg.BaseURL.JoinPath("setup", token))
		return nil
	case args[0] == "sign-in-link" && len(args) == 2:
		admin, err := store.AdminByEmail(ctx, args[1])
		if errors.Is(err, auth.ErrNotInvited) {
			return message("No active Admin has the email " + args[1] + ". Anyone else can ask an Admin for a sign-in link.")
		}
		if err != nil {
			return err
		}
		token, err := store.CreateSignInLink(ctx, admin.ID, "")
		if err != nil {
			return err
		}
		box, err := secret.NewBox(cfg.EncryptionKey)
		if err != nil {
			return err
		}
		svc := &settings.Service{Email: email.NewMailer(email.NewStore(pool, box), cfg.BaseURL, cfg.LogEmail), BaseURL: cfg.BaseURL}
		link := svc.SignInLinkURL(token)
		fmt.Printf("Open this link to add a way to sign in as %s. It works once, for 24 hours:\n\n%s\n", admin.Name, link)
		// So they know, if it wasn't them who asked.
		err = svc.SendSignInLink(ctx, mail.Address{Name: admin.Name, Address: admin.Email}, "", link)
		if err != nil && !errors.Is(err, email.ErrNotSetUp) {
			fmt.Fprintln(os.Stderr, "Couldn't email them about it:", err)
		}
		return nil
	}
	return errors.New(usage)
}

func run(ctx context.Context) error {
	cfg, err := config.Load(os.Getenv)
	if err != nil {
		return err
	}

	pool, err := database.Open(ctx, cfg.DatabaseURL, cfg.DatabasePassword)
	if err != nil {
		return err
	}
	defer pool.Close()
	if _, err := database.Migrate(ctx, pool, migrations.FS); err != nil {
		return err
	}

	q, err := queue.Start()
	if err != nil {
		return err
	}
	defer q.Close()

	box, err := secret.NewBox(cfg.EncryptionKey)
	if err != nil {
		return err
	}
	// It saves what people open and run in the audit log. It goes on until the
	// servers have stopped, so nothing they did last is lost.
	auditWriter, err := audit.NewWriter(pool)
	if err != nil {
		return err
	}
	writerCtx, stopWriter := context.WithCancel(context.WithoutCancel(ctx))
	var writing sync.WaitGroup
	writing.Go(func() { auditWriter.Run(writerCtx) })
	defer func() {
		stopWriter()
		writing.Wait()
	}()

	store := connections.NewStore(pool, box, auditWriter)
	if cfg.BigQueryTestURL != "" {
		slog.Warn("GLINT_BIGQUERY_TEST_URL is set, so BigQuery connections use a stand-in instead of Google")
		store.BigQueryTestURL = cfg.BigQueryTestURL
	}
	syncer, err := connections.NewSyncer(ctx, store, q.JetStream)
	if err != nil {
		return err
	}
	// Wait for the syncer before the deferred calls above close what it uses.
	var background sync.WaitGroup
	syncCtx, stopSyncer := context.WithCancel(ctx)
	background.Go(func() { syncer.Run(syncCtx) })
	// The SQL parser takes a moment to load, so load it before anyone needs it.
	go filters.Warm()
	defer func() {
		stopSyncer()
		background.Wait()
	}()
	conns := &connections.Service{Store: store, Syncer: syncer, Limits: cfg.QueryLimits, Kept: connections.NewKept(cfg.CacheBytes)}
	background.Go(func() { conns.Kept.KeepClean(syncCtx) })

	identityProviders := idp.NewStore(pool, box)
	signIn := auth.New(auth.NewStore(pool), cfg.BaseURL, identityProviders)
	mailer := email.NewMailer(email.NewStore(pool, box), cfg.BaseURL, cfg.LogEmail)
	admin := &settings.Service{Store: settings.NewStore(pool), Email: mailer, BaseURL: cfg.BaseURL, SignInLinks: signIn.Store()}
	if setUp, err := signIn.Store().IsSetUp(ctx); err != nil {
		return err
	} else if !setUp {
		// The link itself is never logged, since logs are often sent elsewhere.
		slog.Warn("Glint isn't set up yet. To get the link that sets it up, run: glint setup-link")
	}
	auditLog := auditlog.NewStore(pool, auditWriter)
	background.Go(func() { auditLog.KeepClean(syncCtx) })
	pictures, err := openImages(ctx, pool, cfg.Images, admin.Store.ImagesThroughGlint)
	if err != nil {
		return err
	}
	if cfg.ImagesThroughGlint {
		pictures.SendAlwaysThroughGlint()
	}
	admin.Images = pictures
	background.Go(func() { pictures.KeepClean(syncCtx) })
	folderStore, chartStore := folders.NewStore(pool), charts.NewStore(pool, auditWriter)
	dashboardStore, documentStore := dashboards.NewStore(pool, auditWriter), documents.NewStore(pool, auditWriter)
	definitions := &contexts.Service{
		Store: contexts.NewStore(pool), Connections: conns, BaseURL: cfg.BaseURL,
		Charts: chartStore, Dashboards: dashboardStore, Documents: documentStore, Images: pictures,
	}
	conns.Context = definitions
	services := server.Services{
		Connections:       conns,
		Folders:           &folders.Service{Store: folderStore},
		Charts:            &charts.Service{Store: chartStore, Runner: conns, BaseURL: cfg.BaseURL, Context: definitions},
		Dashboards:        &dashboards.Service{Store: dashboardStore, Runner: conns, BaseURL: cfg.BaseURL},
		Documents:         &documents.Service{Store: documentStore, Runner: conns, BaseURL: cfg.BaseURL, Images: pictures},
		IdentityProviders: &idp.Service{Store: identityProviders, BaseURL: cfg.BaseURL},
		Email:             &email.Service{Mailer: mailer, BaseURL: cfg.BaseURL},
		SCIM:              scim.New(pool, identityProviders, admin.Store, cfg.BaseURL),
		Apps:              appauth.New(pool, cfg.BaseURL, cfg.MCPURL, cfg.MCPApps, admin.Store.MCPEnabled),
		Settings:          admin,
		Content:           &content.Service{Folders: folderStore, Charts: chartStore},
		Bookmarks:         &bookmarks.Service{Store: bookmarks.NewStore(pool)},
		Search:            &search.Service{Store: search.NewStore(pool)},
		Context:           definitions,
		Notifications:     &notifications.Service{Store: notifications.NewStore(pool)},
		AuditLog:          &auditlog.Service{Store: auditLog},
		Images:            pictures,
	}
	queueCheck := func(ctx context.Context) error {
		_, err := q.JetStream.AccountInfo(ctx)
		return err
	}
	api := server.API(signIn, services, pool.Ping, queueCheck)
	// With `make dev`, the website isn't built, so AI apps get links to charts instead.
	chartView := ""
	if cfg.WebDir != "" {
		if chartView, err = server.ChartView(os.DirFS(cfg.WebDir)); err != nil {
			slog.Warn("AI apps get links to charts, and can't show them, since the website was built without the page for it", "error", err)
		}
	}
	mcp, err := server.MCP(signIn, services, chartView, pool.Ping, queueCheck)
	if err != nil {
		return err
	}
	// Browsers that reach Glint over HTTPS are told to never use plain HTTP.
	secure := func(handler http.Handler, address *url.URL) http.Handler {
		if address.Scheme == "https" {
			return server.HTTPSOnly(handler)
		}
		return handler
	}
	servers := []*http.Server{
		server.New(net.JoinHostPort(cfg.Host, cfg.RPCPort), secure(api, cfg.BaseURL), cfg.TrustedProxies...),
		server.New(net.JoinHostPort(cfg.Host, cfg.MCPPort), secure(mcp, cfg.MCPURL), cfg.TrustedProxies...),
	}
	if cfg.WebDir != "" {
		imageOrigin := ""
		// Browsers never go to a bucket whose images always travel through Glint.
		if pictures.Available() && !pictures.AlwaysThroughGlint {
			imageOrigin = pictures.Bucket.Origin()
		}
		site := secure(server.WithWebsite(api, mcp, os.DirFS(cfg.WebDir), imageOrigin), cfg.BaseURL)
		servers = append(servers, server.New(net.JoinHostPort(cfg.Host, cfg.ClientPort), site, cfg.TrustedProxies...))
	}
	return serve(ctx, servers)
}

// openImages connects to the image bucket, if Glint has one, and checks it.
// A bucket that fails its check doesn't stop Glint: documents still work,
// their images show as unavailable, and /healthz says the bucket is down.
func openImages(ctx context.Context, pool *pgxpool.Pool, cfg *images.Config, throughGlint func(context.Context) (bool, error)) (*images.Images, error) {
	if cfg == nil {
		slog.Info("no image bucket is set, so documents have no images")
		return images.New(pool, nil, throughGlint), nil
	}
	bucket, err := images.Open(cfg)
	if err != nil {
		return nil, err
	}
	checkCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	// The error names the bucket and the operation, never the secret.
	if err := bucket.Check(checkCtx); err != nil {
		slog.Error("the image bucket failed its check, so images are unavailable until it works", "bucket", cfg.Bucket, "endpoint", cfg.Endpoint.String(), "error", err)
	} else {
		slog.Info("the image bucket works", "bucket", cfg.Bucket, "endpoint", cfg.Endpoint.String())
	}
	return images.New(pool, bucket, throughGlint), nil
}

// serve runs the servers until ctx ends or one fails, then lets requests that
// are in progress finish.
func serve(ctx context.Context, servers []*http.Server) error {
	failed := make(chan error, len(servers))
	for _, srv := range servers {
		slog.Info("listening", "address", srv.Addr)
		go func() {
			if err := srv.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
				failed <- fmt.Errorf("serve %s: %w", srv.Addr, err)
			}
		}()
	}

	var err error
	select {
	case <-ctx.Done():
		slog.Info("shutting down")
	case err = <-failed:
	}

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	for _, srv := range servers {
		err = errors.Join(err, srv.Shutdown(shutdownCtx))
	}
	return err
}
