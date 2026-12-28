package connections

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/audit"
	"github.com/falsaffa/glint/backend/internal/secret"
	"github.com/falsaffa/glint/backend/internal/source"
	"github.com/falsaffa/glint/backend/internal/source/bigquery"
	"github.com/falsaffa/glint/backend/internal/source/clickhouse"
	"github.com/falsaffa/glint/backend/internal/source/mongodb"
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
	// ServiceAccount is a BigQuery connection's email, and isn't secret.
	ServiceAccount string
	// ChangedAt is when its settings were last saved.
	ChangedAt time.Time
}

// Details are a connection's settings that aren't for connecting.
type Details struct {
	Name     string
	TimeZone string
}

// Kind is what a connection is to.
type Kind string

const (
	KindPostgres   Kind = "postgres"
	KindBigQuery   Kind = "bigquery"
	KindClickHouse Kind = "clickhouse"
	KindMongoDB    Kind = "mongodb"
)

// Store keeps connections and synced schemas in the Glint database.
type Store struct {
	pool *pgxpool.Pool
	box  *secret.Box
	log  *audit.Writer
	// turns limits how many queries run at once on each database.
	turns turns
	// BigQueryTestURL stands in for Google in tests. Empty means Google.
	BigQueryTestURL string
}

// NewStore keeps connections in pool, with their passwords encrypted by box, and
// notes the queries people run in log.
func NewStore(pool *pgxpool.Pool, box *secret.Box, log *audit.Writer) *Store {
	return &Store{pool: pool, box: box, log: log}
}

const connectionColumns = `id, name, host, port, database_name, username, secret_encrypted, ssl_mode,
	sync_state, sync_error, synced_at, time_zone, kind, project, service_account, max_query_bytes, max_queries, updated_at,
	auth_database, tls_mode, read_from, replica_set`

func (s *Store) scan(row pgx.Row) (Connection, error) {
	var (
		c      Connection
		kind   Kind
		sealed []byte
		// Null for the kinds that don't have them.
		host, database, username, sslMode, project, serviceAccount *string
		authDatabase, tlsMode, readFrom, replicaSet                *string
		port                                                       *uint16
		maxBytes                                                   *int64
		maxQueries                                                 *int
	)
	err := row.Scan(&c.ID, &c.Name, &host, &port, &database, &username, &sealed, &sslMode,
		&c.SyncState, &c.SyncError, &c.SyncedAt, &c.TimeZone, &kind, &project, &serviceAccount, &maxBytes, &maxQueries, &c.ChangedAt,
		&authDatabase, &tlsMode, &readFrom, &replicaSet)
	if errors.Is(err, pgx.ErrNoRows) {
		return Connection{}, ErrNotFound
	}
	if err != nil {
		return Connection{}, err
	}
	opened, err := s.box.Open(sealed, c.ID)
	if err != nil {
		return Connection{}, fmt.Errorf("secret of connection %s: %w", c.ID, err)
	}
	switch kind {
	case KindPostgres:
		c.Source = postgres.Config{Host: *host, Port: *port, Database: *database, Username: *username, Password: opened, SSLMode: *sslMode, MaxQueries: *maxQueries}
	case KindClickHouse:
		c.Source = clickhouse.Config{Host: *host, Port: *port, Database: *database, Username: *username, Password: opened, SSLMode: *sslMode, MaxQueries: *maxQueries}
	case KindBigQuery:
		cfg := bigquery.Config{Project: *project, Key: opened, TestURL: s.BigQueryTestURL}
		if maxBytes != nil {
			cfg.MaxBytes = *maxBytes
		}
		c.Source = cfg
		c.ServiceAccount = *serviceAccount
	case KindMongoDB:
		cfg := mongodb.Config{
			Address: *host, Username: *username, Password: opened, Database: *database, AuthDatabase: *authDatabase,
			TLS: mongodb.TLS(*tlsMode), ReadFrom: mongodb.ReadFrom(*readFrom), MaxQueries: *maxQueries,
		}
		if replicaSet != nil {
			cfg.ReplicaSet = *replicaSet
		}
		c.Source = cfg
	default:
		return Connection{}, fmt.Errorf("connection %s is of an unknown kind, %q", c.ID, kind)
	}
	return c, nil
}

func (s *Store) Get(ctx context.Context, id string) (Connection, error) {
	return s.scan(s.pool.QueryRow(ctx, `SELECT `+connectionColumns+` FROM connections WHERE id = $1`, id))
}

// List returns every connection, and whether the queries people run on them are
// recorded, to tell them so. It asks both in one trip.
func (s *Store) List(ctx context.Context) (list []Connection, recorded bool, err error) {
	batch := &pgx.Batch{}
	batch.Queue(`SELECT ` + connectionColumns + ` FROM connections ORDER BY lower(name)`).Query(func(rows pgx.Rows) error {
		list, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (Connection, error) { return s.scan(row) })
		return err
	})
	batch.Queue(`SELECT audit_enabled AND audit_queries FROM settings`).QueryRow(func(row pgx.Row) error { return row.Scan(&recorded) })
	err = s.pool.SendBatch(ctx, batch).Close()
	return list, recorded, err
}

// row is how a source is stored. Its details that don't apply are null.
type row struct {
	kind                                                       Kind
	secret                                                     string
	host, database, username, sslMode, project, serviceAccount *string
	authDatabase, tlsMode, readFrom, replicaSet                *string
	port                                                       *uint16
	maxBytes                                                   *int64
	maxQueries                                                 *int
}

func toRow(src source.Database) (row, error) {
	switch cfg := src.(type) {
	case postgres.Config:
		return row{
			kind: KindPostgres, secret: cfg.Password,
			host: &cfg.Host, port: &cfg.Port, database: &cfg.Database, username: &cfg.Username, sslMode: &cfg.SSLMode,
			maxQueries: &cfg.MaxQueries,
		}, nil
	case clickhouse.Config:
		return row{
			kind: KindClickHouse, secret: cfg.Password,
			host: &cfg.Host, port: &cfg.Port, database: &cfg.Database, username: &cfg.Username, sslMode: &cfg.SSLMode,
			maxQueries: &cfg.MaxQueries,
		}, nil
	case bigquery.Config:
		key, err := bigquery.ParseKey(cfg.Key)
		if err != nil {
			return row{}, err
		}
		out := row{kind: KindBigQuery, secret: cfg.Key, project: &cfg.Project, serviceAccount: &key.Email}
		if cfg.MaxBytes > 0 {
			out.maxBytes = &cfg.MaxBytes
		}
		return out, nil
	case mongodb.Config:
		tlsMode, readFrom := string(cfg.TLS), string(cfg.ReadFrom)
		out := row{
			kind: KindMongoDB, secret: cfg.Password,
			host: &cfg.Address, database: &cfg.Database, username: &cfg.Username,
			authDatabase: &cfg.AuthDatabase, tlsMode: &tlsMode, readFrom: &readFrom, maxQueries: &cfg.MaxQueries,
		}
		if cfg.ReplicaSet != "" {
			out.replicaSet = &cfg.ReplicaSet
		}
		return out, nil
	}
	return row{}, fmt.Errorf("a source of type %T can't be stored", src)
}

// Create saves a new connection, with its first sync pending.
func (s *Store) Create(ctx context.Context, id string, d Details, src source.Database) error {
	r, err := toRow(src)
	if err != nil {
		return err
	}
	err = pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `
		INSERT INTO connections (id, name, time_zone, kind, secret_encrypted, host, port, database_name, username, ssl_mode,
			project, service_account, max_query_bytes, max_queries, auth_database, tls_mode, read_from, replica_set)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)`,
			id, d.Name, d.TimeZone, r.kind, s.box.Seal(r.secret, id), r.host, r.port, r.database, r.username, r.sslMode,
			r.project, r.serviceAccount, r.maxBytes, r.maxQueries, r.authDatabase, r.tlsMode, r.readFrom, r.replicaSet)
		if err != nil {
			return err
		}
		return audit.Record(ctx, tx, audit.Event{
			Action: glintv1.AuditAction_AUDIT_ACTION_CONNECTION_CREATED, Target: target(id, d.Name),
			Changes: audit.Changed(settingsOf(d, r)[1:]...),
		})
	})
	return nameTaken(err)
}

// Update saves new details and marks a sync as pending, even if one is running:
// that one read the old database, and SaveSchema will discard it. A
// connection's kind never changes.
func (s *Store) Update(ctx context.Context, id string, d Details, src source.Database) error {
	r, err := toRow(src)
	if err != nil {
		return err
	}
	err = pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		before, err := s.scan(tx.QueryRow(ctx, `SELECT `+connectionColumns+` FROM connections WHERE id = $1 FOR UPDATE`, id))
		if err != nil {
			return err
		}
		old, err := toRow(before.Source)
		if err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `
		UPDATE connections
		SET name = $2, time_zone = $3, secret_encrypted = $5, host = $6, port = $7, database_name = $8, username = $9,
			ssl_mode = $10, project = $11, service_account = $12, max_query_bytes = $13, max_queries = $14,
			auth_database = $15, tls_mode = $16, read_from = $17, replica_set = $18,
			sync_state = 'pending', sync_error = '', updated_at = now()
		WHERE id = $1 AND kind = $4`,
			id, d.Name, d.TimeZone, r.kind, s.box.Seal(r.secret, id), r.host, r.port, r.database, r.username, r.sslMode,
			r.project, r.serviceAccount, r.maxBytes, r.maxQueries, r.authDatabase, r.tlsMode, r.readFrom, r.replicaSet)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFound
		}
		changes := changed(settingsOf(Details{before.Name, before.TimeZone}, old), settingsOf(d, r))
		if old.secret != r.secret {
			// What it was, or is, is never kept.
			changes = append(changes, audit.Change{What: map[Kind]string{KindPostgres: "Password", KindClickHouse: "Password", KindBigQuery: "Service account key", KindMongoDB: "Password"}[r.kind], After: "New"})
		}
		if len(changes) == 0 {
			return nil
		}
		return audit.Record(ctx, tx, audit.Event{Action: glintv1.AuditAction_AUDIT_ACTION_CONNECTION_CHANGED, Target: target(id, d.Name), Changes: changes})
	})
	return nameTaken(err)
}

func (s *Store) Delete(ctx context.Context, id string) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		var name string
		err := tx.QueryRow(ctx, `DELETE FROM connections WHERE id = $1 RETURNING name`, id).Scan(&name)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		return audit.Record(ctx, tx, audit.Event{Action: glintv1.AuditAction_AUDIT_ACTION_CONNECTION_DELETED, Target: target(id, name)})
	})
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
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		var name string
		if err := tx.QueryRow(ctx, `
			UPDATE connections SET sync_state = CASE WHEN sync_state = 'running' THEN 'running' ELSE 'pending' END,
				sync_error = CASE WHEN sync_state = 'running' THEN sync_error ELSE '' END
			WHERE id = $1 RETURNING name`, id).Scan(&name); err != nil {
			return err
		}
		return audit.Record(ctx, tx, audit.Event{Action: glintv1.AuditAction_AUDIT_ACTION_CONNECTION_SYNCED, Target: target(id, name)})
	})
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
