// Command glint runs the Glint server.
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"
	// Time zones for filters, whatever the machine has installed.
	_ "time/tzdata"

	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/bookmarks"
	"github.com/falsaffa/glint/backend/internal/charts"
	"github.com/falsaffa/glint/backend/internal/config"
	"github.com/falsaffa/glint/backend/internal/connections"
	"github.com/falsaffa/glint/backend/internal/content"
	"github.com/falsaffa/glint/backend/internal/dashboards"
	"github.com/falsaffa/glint/backend/internal/database"
	"github.com/falsaffa/glint/backend/internal/filters"
	"github.com/falsaffa/glint/backend/internal/folders"
	"github.com/falsaffa/glint/backend/internal/pocketid"
	"github.com/falsaffa/glint/backend/internal/queue"
	"github.com/falsaffa/glint/backend/internal/search"
	"github.com/falsaffa/glint/backend/internal/secret"
	"github.com/falsaffa/glint/backend/internal/server"
	"github.com/falsaffa/glint/backend/internal/settings"
	"github.com/falsaffa/glint/backend/migrations"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx); err != nil {
		slog.Error("glint stopped", "error", err)
		os.Exit(1)
	}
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
	store := connections.NewStore(pool, box)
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
	conns := &connections.Service{Store: store, Syncer: syncer, Limits: cfg.QueryLimits}

	signIn := auth.New(auth.NewStore(pool), cfg.BaseURL, []auth.ProviderConfig{{
		Name:         "pocketid",
		Label:        "PocketID",
		IssuerURL:    cfg.PocketID.IssuerURL,
		ClientID:     cfg.PocketID.ClientID,
		ClientSecret: cfg.PocketID.ClientSecret,

		IssuesAppTokens: true,
	}})
	admin := &settings.Service{Store: settings.NewStore(pool), Email: cfg.Email, BaseURL: cfg.BaseURL}
	if cfg.PocketIDAPIKey != "" {
		client, err := pocketid.New(cfg.PocketID.IssuerURL, cfg.PocketIDAPIKey)
		if err != nil {
			return err
		}
		admin.PocketID = client
	} else {
		slog.Warn("GLINT_POCKETID_API_KEY isn't set, so Glint can't invite anyone")
	}
	if cfg.Email == nil {
		slog.Info("GLINT_EMAIL isn't set, so invitations aren't emailed: admins copy their links instead")
	}
	signIn.Invites = admin
	folderStore, chartStore := folders.NewStore(pool), charts.NewStore(pool)
	services := server.Services{
		Connections: conns,
		Folders:     &folders.Service{Store: folderStore},
		Charts:      &charts.Service{Store: chartStore, Runner: conns},
		Dashboards:  &dashboards.Service{Store: dashboards.NewStore(pool), Runner: conns},
		AppAddress:  cfg.MCPURL,
		Settings:    admin,
		Content:     &content.Service{Folders: folderStore, Charts: chartStore},
		Bookmarks:   &bookmarks.Service{Store: bookmarks.NewStore(pool)},
		Search:      &search.Service{Store: search.NewStore(pool)},
	}
	queueCheck := func(ctx context.Context) error {
		_, err := q.JetStream.AccountInfo(ctx)
		return err
	}
	api := server.API(signIn, services, pool.Ping, queueCheck)
	mcp, err := server.MCP(signIn, services, pool.Ping, queueCheck)
	if err != nil {
		return err
	}
	servers := []*http.Server{
		server.New(net.JoinHostPort(cfg.Host, cfg.RPCPort), api),
		server.New(net.JoinHostPort(cfg.Host, cfg.MCPPort), mcp),
	}
	if cfg.WebDir != "" {
		site := server.WithWebsite(api, os.DirFS(cfg.WebDir))
		servers = append(servers, server.New(net.JoinHostPort(cfg.Host, cfg.ClientPort), site))
	}
	return serve(ctx, servers)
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
