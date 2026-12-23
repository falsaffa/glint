// Package testdb gives each test its own empty Postgres database.
package testdb

import (
	"context"
	"crypto/rand"
	"net/url"
	"os"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
)

// `make test` starts these throwaway servers.
const (
	defaultURL       = "postgres://glint:test@localhost:5433/postgres?sslmode=disable"
	defaultSourceURL = "postgres://glint:test@localhost:5435/postgres?sslmode=disable"
)

// New creates a Glint database, drops it when the test ends, and returns its URL.
func New(t *testing.T) string {
	t.Helper()
	return create(t, "GLINT_TEST_DATABASE_URL", defaultURL)
}

// NewSource is like New, but stands in for a customer's database. It runs on
// the oldest Postgres version that Glint supports.
func NewSource(t *testing.T) string {
	t.Helper()
	return create(t, "GLINT_TEST_SOURCE_DATABASE_URL", defaultSourceURL)
}

// NewNewestSource is like NewSource, but on the newest Postgres: the one the
// Glint database runs on. Some ways of writing exist only in newer versions.
func NewNewestSource(t *testing.T) string {
	t.Helper()
	return create(t, "GLINT_TEST_DATABASE_URL", defaultURL)
}

func create(t *testing.T, variable, fallback string) string {
	t.Helper()
	serverURL := os.Getenv(variable)
	if serverURL == "" {
		serverURL = fallback
	}
	name := "test_" + strings.ToLower(rand.Text())
	exec(t, serverURL, "CREATE DATABASE "+name)
	t.Cleanup(func() {
		// Not DROP DATABASE … WITH (FORCE), which a source on Postgres 12 or older doesn't have.
		exec(t, serverURL, "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '"+name+"' AND pid <> pg_backend_pid()")
		exec(t, serverURL, "DROP DATABASE "+name)
	})

	u, err := url.Parse(serverURL)
	if err != nil {
		t.Fatal(err)
	}
	u.Path = "/" + name
	return u.String()
}

func exec(t *testing.T, serverURL, sql string) {
	t.Helper()
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, serverURL)
	if err != nil {
		t.Fatalf("connect to the test Postgres (is it running? use `make test`): %v", err)
	}
	defer conn.Close(ctx)
	if _, err := conn.Exec(ctx, sql); err != nil {
		t.Fatal(err)
	}
}
