// Package charts keeps saved charts: a database connection, SQL, and a chart
// config, in a folder. Query results are never saved.
package charts

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/access"
	"github.com/falsaffa/glint/backend/internal/audit"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/chartcolors"
	"github.com/falsaffa/glint/backend/internal/filters"
	"github.com/falsaffa/glint/backend/internal/folders"
)

var (
	// ErrNotFound means the chart doesn't exist, or the user can't see it.
	ErrNotFound = errors.New("no such chart")
	// ErrViewOnly means the user can open the chart, but not change it.
	ErrViewOnly = errors.New("can only view the chart")
	// ErrNeedsFolder means moving or deleting a chart, which needs Editor on
	// its folder, by someone who has the chart only through its own grants.
	ErrNeedsFolder = errors.New("needs editor on the chart's folder")
	// ErrConflict means the chart was saved since the version the change started from.
	ErrConflict = errors.New("chart was saved since")
	// ErrNoConnection means the chart's connection doesn't exist.
	ErrNoConnection = errors.New("no such connection")
	// ErrUnstorable means the text holds a character Postgres can't store, such as a null.
	ErrUnstorable = errors.New("text can't be stored")
)

type Chart struct {
	ID           string
	FolderID     string
	Name         string
	Description  string
	ConnectionID string // empty if it was deleted
	SQL          string
	Config       string // JSON
	Version      int64
	CreatedBy    string // a name, or empty if they're gone
	CreatedAt    time.Time
	UpdatedBy    string
	UpdatedAt    time.Time
	Filters      []Filter
}

// Filter names some time conditions in a chart's SQL, whose period can be
// changed without changing the chart.
type Filter struct {
	ID      string   `json:"id"`
	Name    string   `json:"name"`
	Targets []string `json:"targets"`
	// Kind is what its targets hold. Empty means dates, as in filters saved
	// before there were kinds, so a date filter is stored without one.
	Kind filters.Kind `json:"kind,omitempty"`
}

// KindOrDate is what f's targets hold.
func (f Filter) KindOrDate() filters.Kind {
	if f.Kind == "" {
		return filters.Date
	}
	return f.Kind
}

// Summary is what a folder shows about a chart.
type Summary struct {
	ID          string
	FolderID    string
	Name        string
	Description string
	Type        string
	UpdatedBy   string
	UpdatedAt   time.Time
}

// DashboardSummary is what a folder shows about a dashboard.
type DashboardSummary struct {
	ID          string
	FolderID    string
	Name        string
	Description string
	ChartCount  int32
	TextCount   int32
	UpdatedBy   string
	UpdatedAt   time.Time
}

// DocumentSummary is what a folder shows about a document.
type DocumentSummary struct {
	ID          string
	FolderID    string
	Name        string
	Description string
	ChartCount  int32
	// ImageCount is how many images its rows show.
	ImageCount int32
	UpdatedBy  string
	UpdatedAt  time.Time
}

// Contents is what's directly inside a folder, besides other folders, each
// kind by name.
type Contents struct {
	Charts     []Summary
	Dashboards []DashboardSummary
	Documents  []DocumentSummary
}

// Input is what a chart holds, as the user saves it.
type Input struct {
	Name         string
	Description  string
	ConnectionID string // may be empty
	SQL          string
	Config       string
	Filters      []Filter
}

func filtersJSON(filters []Filter) string {
	if filters == nil {
		filters = []Filter{}
	}
	out, _ := json.Marshal(filters)
	return string(out)
}

// Store keeps charts in the Glint database. It checks access to a chart
// through its folder and its own grants, with access.Item.
type Store struct {
	pool *pgxpool.Pool
	log  *audit.Writer
}

// NewStore keeps charts in pool, and notes what people open in log.
func NewStore(pool *pgxpool.Pool, log *audit.Writer) *Store {
	return &Store{pool: pool, log: log}
}

const selectChart = `
	SELECT c.id, c.folder_id, c.name, c.description, coalesce(c.connection_id::text, ''), c.sql, c.config::text,
		c.version, coalesce(cu.name, ''), c.created_at, coalesce(uu.name, ''), c.updated_at, c.filters::text
	FROM charts c
	LEFT JOIN users cu ON cu.id = c.created_by
	LEFT JOIN users uu ON uu.id = c.updated_by`

func read(ctx context.Context, q folders.Querier, id string) (Chart, error) {
	var (
		c       Chart
		filters string
	)
	err := q.QueryRow(ctx, selectChart+` WHERE c.id = $1`, id).Scan(
		&c.ID, &c.FolderID, &c.Name, &c.Description, &c.ConnectionID, &c.SQL, &c.Config,
		&c.Version, &c.CreatedBy, &c.CreatedAt, &c.UpdatedBy, &c.UpdatedAt, &filters)
	if errors.Is(err, pgx.ErrNoRows) {
		return Chart{}, ErrNotFound
	}
	if err != nil {
		return Chart{}, err
	}
	return c, json.Unmarshal([]byte(filters), &c.Filters)
}

// opened is a chart that open found and checked.
type opened struct {
	folderID      string
	version       int64
	level, folder access.Level
}

// open locks a chart for the rest of the transaction, and checks that the user
// has at least need on it, through its folder or its own grants.
func open(ctx context.Context, tx pgx.Tx, id string, need access.Level, lock string) (opened, error) {
	var o opened
	err := tx.QueryRow(ctx, `SELECT folder_id, version FROM charts WHERE id = $1`+lock, id).Scan(&o.folderID, &o.version)
	if errors.Is(err, pgx.ErrNoRows) {
		return opened{}, ErrNotFound
	}
	if err != nil {
		return opened{}, err
	}
	o.level, o.folder, err = access.RequireItem(ctx, tx, auth.CurrentUser(ctx), access.Chart, id, o.folderID, need)
	switch {
	// A chart the user can't see doesn't exist, as far as they know.
	case errors.Is(err, access.ErrNotFound):
		return opened{}, ErrNotFound
	case errors.Is(err, access.ErrDenied):
		return opened{}, ErrViewOnly
	case err != nil:
		return opened{}, err
	}
	return o, nil
}

// needsFolder checks that the user can change the chart's folder, as moving
// and deleting need.
func (o opened) needsFolder() error {
	if o.folder < access.Editor {
		return ErrNeedsFolder
	}
	return nil
}

// CanQuery says whether the user can query a connection, and so write SQL on it.
func (s *Store) CanQuery(ctx context.Context, connectionID string) (bool, error) {
	if connectionID == "" {
		return false, nil
	}
	return access.CanQuery(ctx, s.pool, auth.CurrentUser(ctx), connectionID)
}

// Levels returns the user's access to a chart, and to its folder.
func (s *Store) Levels(ctx context.Context, c Chart) (item, folder access.Level, err error) {
	return access.Item(ctx, s.pool, auth.CurrentUser(ctx), access.Chart, c.ID, c.FolderID)
}

func (s *Store) Get(ctx context.Context, userID, id string) (Chart, error) {
	var chart Chart
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		// The lock keeps the chart from moving between the check and the read.
		if _, err := open(ctx, tx, id, access.Viewer, " FOR SHARE"); err != nil {
			return err
		}
		var err error
		chart, err = read(ctx, tx, id)
		return err
	})
	if err == nil {
		s.log.Opened(ctx, chart.target(), "")
	}
	return chart, err
}

// List returns the charts, dashboards, and documents directly inside a folder, by name.
func (s *Store) List(ctx context.Context, userID, folderID string) (Contents, error) {
	var (
		out    Contents
		opened audit.Target
	)
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		folder, err := folders.CanAccess(ctx, tx, folderID, access.Viewer, folders.LockShare)
		if err != nil {
			return err
		}
		opened = folder.Target()
		out, err = listIn(ctx, tx, folderID)
		return err
	})
	if err == nil {
		s.log.Opened(ctx, opened, "")
	}
	return out, err
}

// ListAsAdmin is List for an admin in Settings › Content, on any folder.
func (s *Store) ListAsAdmin(ctx context.Context, folderID string) (Contents, error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return Contents{}, err
	}
	var (
		out    Contents
		opened = audit.Target{Kind: audit.Folder, ID: folderID}
	)
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		// It's an error if there's no such folder.
		var err error
		if opened.Name, err = folders.Label(ctx, tx, folderID); err != nil {
			return err
		}
		out, err = listIn(ctx, tx, folderID)
		return err
	})
	if err == nil {
		s.log.Opened(ctx, opened, "In Settings › Content")
	}
	return out, err
}

// listIn returns what's in a folder, without checking access.
func listIn(ctx context.Context, q folders.Querier, folderID string) (Contents, error) {
	var out Contents
	rows, err := q.Query(ctx, `
		SELECT c.id, c.folder_id, c.name, c.description, coalesce(c.config->>'type', ''), coalesce(u.name, ''), c.updated_at
		FROM charts c LEFT JOIN users u ON u.id = c.updated_by
		WHERE c.folder_id = $1
		ORDER BY lower(c.name), c.created_at`, folderID)
	if err != nil {
		return Contents{}, err
	}
	out.Charts, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (Summary, error) {
		var c Summary
		err := row.Scan(&c.ID, &c.FolderID, &c.Name, &c.Description, &c.Type, &c.UpdatedBy, &c.UpdatedAt)
		return c, err
	})
	if err != nil {
		return Contents{}, err
	}
	rows, err = q.Query(ctx, `
		SELECT d.id, d.folder_id, d.name, d.description,
			(SELECT count(*) FROM dashboard_charts dc WHERE dc.dashboard_id = d.id)::int,
			(SELECT count(*) FROM dashboard_texts dt WHERE dt.dashboard_id = d.id)::int, coalesce(u.name, ''), d.updated_at
		FROM dashboards d LEFT JOIN users u ON u.id = d.updated_by
		WHERE d.folder_id = $1
		ORDER BY lower(d.name), d.created_at`, folderID)
	if err != nil {
		return Contents{}, err
	}
	out.Dashboards, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (DashboardSummary, error) {
		var d DashboardSummary
		err := row.Scan(&d.ID, &d.FolderID, &d.Name, &d.Description, &d.ChartCount, &d.TextCount, &d.UpdatedBy, &d.UpdatedAt)
		return d, err
	})
	if err != nil {
		return Contents{}, err
	}
	rows, err = q.Query(ctx, `
		SELECT d.id, d.folder_id, d.name, d.description,
			(SELECT count(*) FROM document_charts dc WHERE dc.document_id = d.id)::int,
			(SELECT count(*) FROM document_images di WHERE di.document_id = d.id AND di.block_id IS NOT NULL)::int, coalesce(u.name, ''), d.updated_at
		FROM documents d LEFT JOIN users u ON u.id = d.updated_by
		WHERE d.folder_id = $1
		ORDER BY lower(d.name), d.created_at`, folderID)
	if err != nil {
		return Contents{}, err
	}
	out.Documents, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (DocumentSummary, error) {
		var d DocumentSummary
		err := row.Scan(&d.ID, &d.FolderID, &d.Name, &d.Description, &d.ChartCount, &d.ImageCount, &d.UpdatedBy, &d.UpdatedAt)
		return d, err
	})
	return out, err
}

func (s *Store) Create(ctx context.Context, userID, folderID string, in Input) (Chart, error) {
	var chart Chart
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		// The lock keeps the folder from going away meanwhile.
		if _, err := folders.CanAccess(ctx, tx, folderID, access.Editor, folders.LockShare); err != nil {
			return err
		}
		var id string
		err := tx.QueryRow(ctx, `
			INSERT INTO charts (folder_id, name, description, connection_id, sql, config, created_by, updated_by, filters)
			VALUES ($1, $2, $3, nullif($4, '')::uuid, $5, $6::jsonb, $7, $7, $8::jsonb)
			RETURNING id`, folderID, in.Name, in.Description, in.ConnectionID, in.SQL, in.Config, userID, filtersJSON(in.Filters)).Scan(&id)
		if err != nil {
			return err
		}
		if chart, err = read(ctx, tx, id); err != nil {
			return err
		}
		return folders.Record(ctx, tx, glintv1.AuditAction_AUDIT_ACTION_CONTENT_CREATED, chart.target(), folderID)
	})
	return chart, constraint(err)
}

// Update replaces what a chart holds, if it's still at the given version.
func (s *Store) Update(ctx context.Context, userID, id string, version int64, in Input) (Chart, error) {
	return s.change(ctx, userID, id, func(tx pgx.Tx, o opened) error {
		if o.version != version {
			return ErrConflict
		}
		_, err := tx.Exec(ctx, `
			UPDATE charts SET name = $2, description = $3, connection_id = nullif($4, '')::uuid, sql = $5, config = $6::jsonb,
				filters = $8::jsonb, version = version + 1, updated_by = $7, updated_at = now()
			WHERE id = $1`, id, in.Name, in.Description, in.ConnectionID, in.SQL, in.Config, userID, filtersJSON(in.Filters))
		return err
	})
}

// Rename changes a chart's name. It counts as a save, so anyone editing the
// chart meanwhile is told before they replace it.
func (s *Store) Rename(ctx context.Context, userID, id, name string) (Chart, error) {
	return s.change(ctx, userID, id, func(tx pgx.Tx, _ opened) error {
		_, err := tx.Exec(ctx, `
			UPDATE charts SET name = $2, version = version + 1, updated_by = $3, updated_at = now() WHERE id = $1`,
			id, name, userID)
		return err
	})
}

// Move puts a chart in another folder. Its contents stay as they are, so its version does too.
func (s *Store) Move(ctx context.Context, userID, id, folderID string) (Chart, error) {
	return s.change(ctx, userID, id, func(tx pgx.Tx, o opened) error {
		if err := o.needsFolder(); err != nil {
			return err
		}
		if _, err := folders.CanAccess(ctx, tx, folderID, access.Editor, folders.LockShare); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `UPDATE charts SET folder_id = $2 WHERE id = $1`, id, folderID)
		return err
	})
}

func (s *Store) change(ctx context.Context, userID, id string, apply func(tx pgx.Tx, o opened) error) (Chart, error) {
	var chart Chart
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		o, err := open(ctx, tx, id, access.Editor, " FOR UPDATE")
		if err != nil {
			return err
		}
		before, err := read(ctx, tx, id)
		if err != nil {
			return err
		}
		if err := apply(tx, o); err != nil {
			return err
		}
		if chart, err = read(ctx, tx, id); err != nil {
			return err
		}
		return recordChange(ctx, tx, before, chart)
	})
	return chart, constraint(err)
}

func (s *Store) Delete(ctx context.Context, userID, id string) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		o, err := open(ctx, tx, id, access.Viewer, " FOR UPDATE")
		if err != nil {
			return err
		}
		if err := o.needsFolder(); err != nil {
			return err
		}
		gone := Chart{ID: id}
		if err := tx.QueryRow(ctx, `DELETE FROM charts WHERE id = $1 RETURNING name`, id).Scan(&gone.Name); err != nil {
			return err
		}
		return folders.Record(ctx, tx, glintv1.AuditAction_AUDIT_ACTION_CONTENT_DELETED, gone.target(), o.folderID)
	})
}

// Sharing returns who a chart is shared with, for anyone who can open it.
func (s *Store) Sharing(ctx context.Context, id string) (access.Sharing, error) {
	var out access.Sharing
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		o, err := open(ctx, tx, id, access.Viewer, " FOR SHARE")
		if err != nil {
			return err
		}
		out, err = access.ItemSharing(ctx, tx, access.Chart, id, o.folderID, o.level)
		return err
	})
	return out, err
}

// Share replaces who a chart is shared with. The user can add, change, or
// remove only grants at or below their own access to it.
func (s *Store) Share(ctx context.Context, id string, grants []access.Grant) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		o, err := open(ctx, tx, id, access.Viewer, " FOR UPDATE")
		if err != nil {
			return err
		}
		return access.SetItemSharing(ctx, tx, auth.CurrentUser(ctx), access.Chart, id, o.folderID, o.level, grants)
	})
}

// Count counts the charts that use a connection, in every folder, dashboard,
// document, metric, and attachment, since deleting the connection affects them all.
func (s *Store) Count(ctx context.Context, connectionID string) (int64, error) {
	var n int64
	err := s.pool.QueryRow(ctx, `
		SELECT (SELECT count(*) FROM charts WHERE connection_id = $1)
			+ (SELECT count(*) FROM dashboard_charts WHERE connection_id = $1)
			+ (SELECT count(*) FROM document_charts WHERE connection_id = $1)
			+ (SELECT count(*) FROM context_charts c JOIN context_entries e ON e.id = c.entry_id
				WHERE c.connection_id = $1 AND e.archived_at IS NULL)
			+ (SELECT count(*) FROM context_attachments a JOIN context_entries e ON e.id = a.entry_id, jsonb_array_elements(a.content->'charts') c
				WHERE a.connection_ids @> ARRAY[$1::uuid::text] AND c->>'connectionId' = $1::uuid::text AND e.archived_at IS NULL)`, connectionID).Scan(&n)
	return n, err
}

// Colors returns the organization's chart colors.
func (s *Store) Colors(ctx context.Context) (chartcolors.Colors, error) {
	return chartcolors.Get(ctx, s.pool)
}

// constraint turns a broken database constraint into an error that says why.
func constraint(err error) error {
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) {
		return err
	}
	switch {
	case pgErr.Code == "23503" && (pgErr.ConstraintName == "charts_connection_id_fkey" || pgErr.ConstraintName == "shown_charts_connection_id_fkey"):
		return ErrNoConnection
	// A null character, which text and jsonb can't hold.
	case pgErr.Code == "22021" || pgErr.Code == "22P05":
		return ErrUnstorable
	}
	return err
}
