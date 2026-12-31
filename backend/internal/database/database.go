// Package database connects to the Glint database and migrates it.
package database

import (
	"context"
	"fmt"
	"io/fs"
	"log/slog"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
	"github.com/pressly/goose/v3/lock"
)

// Open connects to the Glint database. A non-empty password overrides the URL's.
func Open(ctx context.Context, url, password string) (*pgxpool.Pool, error) {
	cfg, err := pgxpool.ParseConfig(url)
	if err != nil {
		return nil, fmt.Errorf("parse database URL: %w", err)
	}
	if password != "" {
		cfg.ConnConfig.Password = password
	}
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, fmt.Errorf("open database: %w", err)
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("connect to database: %w", err)
	}
	return pool, nil
}

// oldestVersion is the oldest Postgres that the Glint database runs on, the
// first with NULLS NOT DISTINCT. A customer's database can be older.
const oldestVersion = 15

// checkVersion refuses a Postgres that's too old, before a migration fails
// partway on it.
func checkVersion(ctx context.Context, pool *pgxpool.Pool) error {
	var number int
	if err := pool.QueryRow(ctx, "SELECT current_setting('server_version_num')::int").Scan(&number); err != nil {
		return fmt.Errorf("read the database's version: %w", err)
	}
	if version := number / 10000; version < oldestVersion {
		return fmt.Errorf("the Glint database is on Postgres %d, and Glint needs Postgres %d or newer. Nothing in it was changed", version, oldestVersion)
	}
	return nil
}

// Migrate applies pending migrations and returns how many ran. It holds a
// Postgres advisory lock, so instances starting together don't collide.
func Migrate(ctx context.Context, pool *pgxpool.Pool, migrations fs.FS) (int, error) {
	if err := checkVersion(ctx, pool); err != nil {
		return 0, err
	}
	locker, err := lock.NewPostgresSessionLocker()
	if err != nil {
		return 0, fmt.Errorf("create migration lock: %w", err)
	}
	db := stdlib.OpenDBFromPool(pool)
	defer db.Close()

	// Migrations are named by when they were made, so two branches can each add
	// one. Whichever merges second may sort before one a database already has,
	// so it's applied anyway, rather than refused as missing.
	provider, err := goose.NewProvider(goose.DialectPostgres, db, migrations,
		goose.WithSessionLocker(locker), goose.WithAllowOutofOrder(true))
	if err != nil {
		return 0, fmt.Errorf("load migrations: %w", err)
	}
	results, err := provider.Up(ctx)
	if err != nil {
		return 0, fmt.Errorf("apply migrations: %w", err)
	}
	for _, r := range results {
		slog.Info("applied migration", "file", r.Source.Path, "duration", r.Duration)
	}
	return len(results), nil
}
