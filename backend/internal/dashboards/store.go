// Package dashboards keeps dashboards: charts of their own, placed on a
// 16-column grid, in a folder. A dashboard's charts are copies, never links to
// saved charts. Query results are never saved.
package dashboards

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/falsaffa/glint/backend/internal/charts"
	"github.com/falsaffa/glint/backend/internal/folders"
)

var (
	// ErrNotFound means the dashboard doesn't exist, or the user can't see it.
	ErrNotFound = errors.New("no such dashboard")
	// ErrChartNotFound means the dashboard has no such chart.
	ErrChartNotFound = errors.New("no such dashboard chart")
	// ErrConflict means the dashboard was saved since the version the change started from.
	ErrConflict = errors.New("dashboard was saved since")
	// ErrNoConnection means one of the charts' connections doesn't exist.
	ErrNoConnection = errors.New("no such connection")
	// ErrUnstorable means the text holds a character Postgres can't store, such as a null.
	ErrUnstorable = errors.New("text can't be stored")
)

// Place is where a chart sits on the grid, in grid boxes.
type Place struct {
	Column, Row, Width, Height int32
}

// Chart is a chart that belongs to one dashboard.
type Chart struct {
	ID           string // empty in an input for a new chart
	Title        string
	Description  string
	ConnectionID string // empty if it was deleted
	SQL          string
	Config       string // JSON
	Place        Place
	Filters      []charts.Filter
}

type Dashboard struct {
	ID          string
	FolderID    string
	Name        string
	Description string
	Charts      []Chart // in reading order
	Version     int64
	CreatedBy   string // a name, or empty if they're gone
	CreatedAt   time.Time
	UpdatedBy   string
	UpdatedAt   time.Time
}

// Input is what a dashboard holds, as the user saves it.
type Input struct {
	Name        string
	Description string
	Charts      []Chart
}

// Store keeps dashboards in the Glint database. It checks access to a
// dashboard through its folder, with folders.CanAccess.
type Store struct {
	pool *pgxpool.Pool
}

func NewStore(pool *pgxpool.Pool) *Store {
	return &Store{pool: pool}
}

func read(ctx context.Context, tx pgx.Tx, id string) (Dashboard, error) {
	var d Dashboard
	err := tx.QueryRow(ctx, `
		SELECT d.id, d.folder_id, d.name, d.description, d.version,
			coalesce(cu.name, ''), d.created_at, coalesce(uu.name, ''), d.updated_at
		FROM dashboards d
		LEFT JOIN users cu ON cu.id = d.created_by
		LEFT JOIN users uu ON uu.id = d.updated_by
		WHERE d.id = $1`, id).Scan(
		&d.ID, &d.FolderID, &d.Name, &d.Description, &d.Version, &d.CreatedBy, &d.CreatedAt, &d.UpdatedBy, &d.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return Dashboard{}, ErrNotFound
	}
	if err != nil {
		return Dashboard{}, err
	}
	rows, err := tx.Query(ctx, `
		SELECT `+chartColumns+`
		FROM dashboard_charts WHERE dashboard_id = $1 ORDER BY position`, id)
	if err != nil {
		return Dashboard{}, err
	}
	d.Charts, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (Chart, error) { return scanChart(row) })
	return d, err
}

// chartColumns are what scanChart reads.
const chartColumns = `id, title, description, coalesce(connection_id::text, ''), sql, config::text,
	grid_column, grid_row, width, height, filters`

func scanChart(row pgx.Row) (Chart, error) {
	var (
		c       Chart
		filters []byte
	)
	err := row.Scan(&c.ID, &c.Title, &c.Description, &c.ConnectionID, &c.SQL, &c.Config,
		&c.Place.Column, &c.Place.Row, &c.Place.Width, &c.Place.Height, &filters)
	if err != nil {
		return Chart{}, err
	}
	return c, json.Unmarshal(filters, &c.Filters)
}

// open locks a dashboard for the rest of the transaction, and checks that the
// user can see its folder. It returns the dashboard's version.
func open(ctx context.Context, tx pgx.Tx, userID, id, lock string) (version int64, err error) {
	var folderID string
	err = tx.QueryRow(ctx, `SELECT folder_id, version FROM dashboards WHERE id = $1`+lock, id).Scan(&folderID, &version)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, ErrNotFound
	}
	if err != nil {
		return 0, err
	}
	// A dashboard in a folder the user can't see doesn't exist, as far as they know.
	if _, err := folders.CanAccess(ctx, tx, userID, folderID, folders.NoLock); errors.Is(err, folders.ErrNotFound) {
		return 0, ErrNotFound
	} else if err != nil {
		return 0, err
	}
	return version, nil
}

func (s *Store) Get(ctx context.Context, userID, id string) (Dashboard, error) {
	var d Dashboard
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		// The lock keeps the dashboard from moving or changing between the check and the read.
		if _, err := open(ctx, tx, userID, id, " FOR SHARE"); err != nil {
			return err
		}
		var err error
		d, err = read(ctx, tx, id)
		return err
	})
	return d, err
}

// Chart returns one of a dashboard's charts.
func (s *Store) Chart(ctx context.Context, userID, dashboardID, chartID string) (Chart, error) {
	var c Chart
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := open(ctx, tx, userID, dashboardID, " FOR SHARE"); err != nil {
			return err
		}
		var err error
		c, err = scanChart(tx.QueryRow(ctx, `
			SELECT `+chartColumns+`
			FROM dashboard_charts WHERE dashboard_id = $1 AND id = $2`, dashboardID, chartID))
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrChartNotFound
		}
		return err
	})
	return c, err
}

func (s *Store) Create(ctx context.Context, userID, folderID string, in Input) (Dashboard, error) {
	var d Dashboard
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		// The lock keeps the folder from going away meanwhile.
		if _, err := folders.CanAccess(ctx, tx, userID, folderID, folders.LockShare); err != nil {
			return err
		}
		var id string
		err := tx.QueryRow(ctx, `
			INSERT INTO dashboards (folder_id, name, description, created_by, updated_by)
			VALUES ($1, $2, $3, $4, $4) RETURNING id`, folderID, in.Name, in.Description, userID).Scan(&id)
		if err != nil {
			return err
		}
		if err := writeCharts(ctx, tx, id, nil, in.Charts); err != nil {
			return err
		}
		d, err = read(ctx, tx, id)
		return err
	})
	return d, constraint(err)
}

// Update replaces a dashboard and all of its charts, if it's still at the given version.
func (s *Store) Update(ctx context.Context, userID, id string, version int64, in Input) (Dashboard, error) {
	return s.change(ctx, userID, id, func(tx pgx.Tx, current int64) error {
		if current != version {
			return ErrConflict
		}
		_, err := tx.Exec(ctx, `
			UPDATE dashboards SET name = $2, description = $3, version = version + 1, updated_by = $4, updated_at = now()
			WHERE id = $1`, id, in.Name, in.Description, userID)
		if err != nil {
			return err
		}
		rows, err := tx.Query(ctx, `SELECT id FROM dashboard_charts WHERE dashboard_id = $1`, id)
		if err != nil {
			return err
		}
		ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			return err
		}
		own := map[string]bool{}
		for _, chartID := range ids {
			own[chartID] = true
		}
		if _, err := tx.Exec(ctx, `DELETE FROM dashboard_charts WHERE dashboard_id = $1`, id); err != nil {
			return err
		}
		return writeCharts(ctx, tx, id, own, in.Charts)
	})
}

// writeCharts adds a dashboard's charts in order. A chart keeps its id if it
// was already the dashboard's, and gets a new one otherwise, so that two
// dashboards never share a chart.
func writeCharts(ctx context.Context, tx pgx.Tx, dashboardID string, own map[string]bool, list []Chart) error {
	batch := &pgx.Batch{}
	for i, c := range list {
		id := c.ID
		if !own[id] {
			id = uuid.NewString()
		}
		filters := c.Filters
		if filters == nil {
			filters = []charts.Filter{}
		}
		filtersJSON, err := json.Marshal(filters)
		if err != nil {
			return err
		}
		batch.Queue(`
			INSERT INTO dashboard_charts (id, dashboard_id, position, title, description, connection_id, sql, config,
				grid_column, grid_row, width, height, filters)
			VALUES ($1, $2, $3, $4, $5, nullif($6, '')::uuid, $7, $8::jsonb, $9, $10, $11, $12, $13::jsonb)`,
			id, dashboardID, i, c.Title, c.Description, c.ConnectionID, c.SQL, c.Config,
			c.Place.Column, c.Place.Row, c.Place.Width, c.Place.Height, string(filtersJSON))
	}
	return tx.SendBatch(ctx, batch).Close()
}

// Rename changes a dashboard's name. It counts as a save, so anyone editing
// the dashboard meanwhile is told before they replace it.
func (s *Store) Rename(ctx context.Context, userID, id, name string) (Dashboard, error) {
	return s.change(ctx, userID, id, func(tx pgx.Tx, _ int64) error {
		_, err := tx.Exec(ctx, `
			UPDATE dashboards SET name = $2, version = version + 1, updated_by = $3, updated_at = now() WHERE id = $1`,
			id, name, userID)
		return err
	})
}

// Move puts a dashboard in another folder. Its contents stay as they are, so its version does too.
func (s *Store) Move(ctx context.Context, userID, id, folderID string) (Dashboard, error) {
	return s.change(ctx, userID, id, func(tx pgx.Tx, _ int64) error {
		if _, err := folders.CanAccess(ctx, tx, userID, folderID, folders.LockShare); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `UPDATE dashboards SET folder_id = $2 WHERE id = $1`, id, folderID)
		return err
	})
}

func (s *Store) change(ctx context.Context, userID, id string, apply func(tx pgx.Tx, version int64) error) (Dashboard, error) {
	var d Dashboard
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		version, err := open(ctx, tx, userID, id, " FOR UPDATE")
		if err != nil {
			return err
		}
		if err := apply(tx, version); err != nil {
			return err
		}
		d, err = read(ctx, tx, id)
		return err
	})
	return d, constraint(err)
}

// Delete removes a dashboard and its charts.
func (s *Store) Delete(ctx context.Context, userID, id string) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := open(ctx, tx, userID, id, " FOR UPDATE"); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `DELETE FROM dashboards WHERE id = $1`, id)
		return err
	})
}

// constraint turns a broken database constraint into an error that says why.
func constraint(err error) error {
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) {
		return err
	}
	switch {
	case pgErr.Code == "23503" && pgErr.ConstraintName == "dashboard_charts_connection_id_fkey":
		return ErrNoConnection
	// A null character, which text and jsonb can't hold.
	case pgErr.Code == "22021" || pgErr.Code == "22P05":
		return ErrUnstorable
	}
	return err
}
