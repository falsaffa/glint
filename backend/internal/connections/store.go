package connections

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/falsaffa/glint/backend/internal/secret"
	"github.com/falsaffa/glint/backend/internal/source"
	"github.com/falsaffa/glint/backend/internal/source/postgres"
)

var (
	ErrNotFound  = errors.New("no such connection")
	ErrNameTaken = errors.New("connection name is taken")
)

type SyncState string

const (
	SyncPending   SyncState = "pending"
	SyncRunning   SyncState = "running"
	SyncSucceeded SyncState = "succeeded"
	SyncFailed    SyncState = "failed"
)

// Connection is a stored connection. Its source includes the decrypted
// password or key, so never log one or return it from the API as it is.
type Connection struct {
	ID        string
	Name      string
	Source    source.Database
	SyncState SyncState
	SyncError string
	SyncedAt  *time.Time
	// TimeZone is an IANA name, such as America/New_York.
	TimeZone string
}

// Details are a connection's settings that aren't for connecting.
type Details struct {
	Name     string
	TimeZone string
}

// Store keeps connections and synced schemas in the Glint database.
type Store struct {
	pool *pgxpool.Pool
	box  *secret.Box
}

func NewStore(pool *pgxpool.Pool, box *secret.Box) *Store {
	return &Store{pool: pool, box: box}
}

const connectionColumns = `id, name, host, port, database_name, username, secret_encrypted, ssl_mode, sync_state, sync_error, synced_at, time_zone`

func (s *Store) scan(row pgx.Row) (Connection, error) {
	var (
		c      Connection
		pg     postgres.Config
		sealed []byte
	)
	err := row.Scan(&c.ID, &c.Name, &pg.Host, &pg.Port, &pg.Database, &pg.Username,
		&sealed, &pg.SSLMode, &c.SyncState, &c.SyncError, &c.SyncedAt, &c.TimeZone)
	if errors.Is(err, pgx.ErrNoRows) {
		return Connection{}, ErrNotFound
	}
	if err != nil {
		return Connection{}, err
	}
	pg.Password, err = s.box.Open(sealed, c.ID)
	if err != nil {
		return Connection{}, fmt.Errorf("password of connection %s: %w", c.ID, err)
	}
	c.Source = pg
	return c, nil
}

func (s *Store) Get(ctx context.Context, id string) (Connection, error) {
	return s.scan(s.pool.QueryRow(ctx, `SELECT `+connectionColumns+` FROM connections WHERE id = $1`, id))
}

func (s *Store) List(ctx context.Context) ([]Connection, error) {
	rows, err := s.pool.Query(ctx, `SELECT `+connectionColumns+` FROM connections ORDER BY lower(name)`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Connection, error) { return s.scan(row) })
}

// Create saves a new connection, with its first sync pending.
func (s *Store) Create(ctx context.Context, id string, d Details, cfg postgres.Config) error {
	_, err := s.pool.Exec(ctx, `
		INSERT INTO connections (id, name, host, port, database_name, username, secret_encrypted, ssl_mode, time_zone)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
		id, d.Name, cfg.Host, cfg.Port, cfg.Database, cfg.Username, s.box.Seal(cfg.Password, id), cfg.SSLMode, d.TimeZone)
	return nameTaken(err)
}

// Update saves new details and marks a sync as pending, even if one is running:
// that one read the old database, and SaveSchema will discard it.
func (s *Store) Update(ctx context.Context, id string, d Details, cfg postgres.Config) error {
	tag, err := s.pool.Exec(ctx, `
		UPDATE connections
		SET name = $2, host = $3, port = $4, database_name = $5, username = $6, secret_encrypted = $7,
			ssl_mode = $8, time_zone = $9, sync_state = 'pending', sync_error = '', updated_at = now()
		WHERE id = $1`,
		id, d.Name, cfg.Host, cfg.Port, cfg.Database, cfg.Username, s.box.Seal(cfg.Password, id), cfg.SSLMode, d.TimeZone)
	if err == nil && tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nameTaken(err)
}

func (s *Store) Delete(ctx context.Context, id string) error {
	tag, err := s.pool.Exec(ctx, `DELETE FROM connections WHERE id = $1`, id)
	if err == nil && tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return err
}

func nameTaken(err error) error {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.ConstraintName == "connections_name_key" {
		return ErrNameTaken
	}
	return err
}

// RequestSync marks a sync as pending, unless one is already running.
func (s *Store) RequestSync(ctx context.Context, id string) error {
	_, err := s.pool.Exec(ctx, `
		UPDATE connections SET sync_state = 'pending', sync_error = ''
		WHERE id = $1 AND sync_state <> 'running'`, id)
	return err
}

// UnfinishedSyncs returns the connections whose sync was cut short by a
// restart, after marking them as pending again.
func (s *Store) UnfinishedSyncs(ctx context.Context) ([]string, error) {
	rows, err := s.pool.Query(ctx, `
		UPDATE connections SET sync_state = 'pending'
		WHERE sync_state IN ('pending', 'running')
		RETURNING id`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[string])
}

// ClaimSync moves a pending sync to running. It returns ErrNotFound if there is
// nothing to do.
func (s *Store) ClaimSync(ctx context.Context, id string) (Connection, error) {
	return s.scan(s.pool.QueryRow(ctx, `
		UPDATE connections SET sync_state = 'running'
		WHERE id = $1 AND sync_state = 'pending'
		RETURNING `+connectionColumns, id))
}

// FailSync records why a running sync failed. The previous schema stays.
func (s *Store) FailSync(ctx context.Context, id, message string) error {
	_, err := s.pool.Exec(ctx, `
		UPDATE connections SET sync_state = 'failed', sync_error = $2
		WHERE id = $1 AND sync_state = 'running'`, id, message)
	return err
}
