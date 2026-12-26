// Package dashboards keeps dashboards: charts of their own, and text, placed on
// a 32-column grid, in a folder. A dashboard's charts are copies, never links to
// saved charts. Query results are never saved in the Glint database.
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

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/access"
	"github.com/falsaffa/glint/backend/internal/audit"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/chartcolors"
	"github.com/falsaffa/glint/backend/internal/charts"
	"github.com/falsaffa/glint/backend/internal/filters"
	"github.com/falsaffa/glint/backend/internal/folders"
)

var (
	// ErrNotFound means the dashboard doesn't exist, or the user can't see it.
	ErrNotFound = errors.New("no such dashboard")
	// ErrViewOnly means the user can open the dashboard, but not change it.
	ErrViewOnly = errors.New("can only view the dashboard")
	// ErrNeedsFolder means moving or deleting a dashboard, which needs Editor
	// on its folder, by someone who has it only through its own grants.
	ErrNeedsFolder = errors.New("needs editor on the dashboard's folder")
	// ErrChartNotFound means the dashboard has no such chart.
	ErrChartNotFound = errors.New("no such dashboard chart")
	// ErrConflict means the dashboard was saved since the version the change started from.
	ErrConflict = errors.New("dashboard was saved since")
	// ErrNoConnection means one of the charts' connections doesn't exist.
	ErrNoConnection = errors.New("no such connection")
	// ErrUnstorable means the text holds a character Postgres can't store, such as a null.
	ErrUnstorable = errors.New("text can't be stored")
)

// Context keeps copies of what's on a dashboard as JSON, by the names that
// Place, Chart, Text, and Filter have in it. Don't change them.

// Place is where a chart or text sits on the grid, in grid boxes.
type Place struct {
	Column int32 `json:"column"`
	Row    int32 `json:"row"`
	Width  int32 `json:"width"`
	Height int32 `json:"height"`
}

// Chart is a chart that belongs to one dashboard.
type Chart struct {
	ID           string          `json:"id"` // empty in an input for a new chart
	Title        string          `json:"title"`
	Description  string          `json:"description"`
	ConnectionID string          `json:"connectionId"` // empty if it was deleted
	SQL          string          `json:"sql"`
	Config       string          `json:"config"` // JSON
	Place        Place           `json:"place"`
	Filters      []charts.Filter `json:"filters"`
}

// Text is Markdown on a dashboard.
type Text struct {
	ID       string `json:"id"` // empty in an input for new text
	Markdown string `json:"markdown"`
	Place    Place  `json:"place"`
	Padding  string `json:"padding"` // none, medium, or extra_large
}

type Dashboard struct {
	ID          string
	FolderID    string
	Name        string
	Description string
	Charts      []Chart // in reading order
	Texts       []Text  // in reading order
	Filters     []Filter
	Version     int64
	CreatedBy   string // a name, or empty if they're gone
	CreatedAt   time.Time
	UpdatedBy   string
	UpdatedAt   time.Time
	// CacheMinutes is how long its results are kept, or nil for the default.
	CacheMinutes *int32
	// DefaultCacheMinutes is an admin's choice, for dashboards without their own.
	DefaultCacheMinutes int32
}

// Input is what a dashboard holds, as the user saves it.
type Input struct {
	Name        string
	Description string
	Charts      []Chart
	Texts       []Text
	// Filters link to charts by the ids in Charts, which are replaced for new charts.
	Filters []Filter
}

// Store keeps dashboards in the Glint database. It checks access to a
// dashboard through its folder and its own grants, with access.Item.
type Store struct {
	pool *pgxpool.Pool
	log  *audit.Writer
}

// NewStore keeps dashboards in pool, and notes what people open in log.
func NewStore(pool *pgxpool.Pool, log *audit.Writer) *Store {
	return &Store{pool: pool, log: log}
}

func read(ctx context.Context, tx pgx.Tx, id string) (Dashboard, error) {
	var (
		d       Dashboard
		filters []byte
	)
	err := tx.QueryRow(ctx, `
		SELECT d.id, d.folder_id, d.name, d.description, d.version,
			coalesce(cu.name, ''), d.created_at, coalesce(uu.name, ''), d.updated_at, d.filters,
			d.cache_minutes, (SELECT dashboard_cache_minutes FROM settings)
		FROM dashboards d
		LEFT JOIN users cu ON cu.id = d.created_by
		LEFT JOIN users uu ON uu.id = d.updated_by
		WHERE d.id = $1`, id).Scan(
		&d.ID, &d.FolderID, &d.Name, &d.Description, &d.Version, &d.CreatedBy, &d.CreatedAt, &d.UpdatedBy, &d.UpdatedAt,
		&filters, &d.CacheMinutes, &d.DefaultCacheMinutes)
	if errors.Is(err, pgx.ErrNoRows) {
		return Dashboard{}, ErrNotFound
	}
	if err != nil {
		return Dashboard{}, err
	}
	if err := json.Unmarshal(filters, &d.Filters); err != nil {
		return Dashboard{}, err
	}
	rows, err := tx.Query(ctx, `
		SELECT `+chartColumns+`
		FROM dashboard_charts WHERE dashboard_id = $1 ORDER BY position`, id)
	if err != nil {
		return Dashboard{}, err
	}
	d.Charts, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (Chart, error) { return scanChart(row) })
	if err != nil {
		return Dashboard{}, err
	}
	rows, err = tx.Query(ctx, `
		SELECT id, markdown, grid_column, grid_row, width, height, padding
		FROM dashboard_texts WHERE dashboard_id = $1 ORDER BY grid_row, grid_column`, id)
	if err != nil {
		return Dashboard{}, err
	}
	d.Texts, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (Text, error) {
		var t Text
		err := row.Scan(&t.ID, &t.Markdown, &t.Place.Column, &t.Place.Row, &t.Place.Width, &t.Place.Height, &t.Padding)
		return t, err
	})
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

// opened is a dashboard that open found and checked.
type opened struct {
	folderID      string
	version       int64
	level, folder access.Level
}

// open locks a dashboard for the rest of the transaction, and checks that the
// user has at least need on it, through its folder or its own grants.
func open(ctx context.Context, tx pgx.Tx, id string, need access.Level, lock string) (opened, error) {
	var o opened
	err := tx.QueryRow(ctx, `SELECT folder_id, version FROM dashboards WHERE id = $1`+lock, id).Scan(&o.folderID, &o.version)
	if errors.Is(err, pgx.ErrNoRows) {
		return opened{}, ErrNotFound
	}
	if err != nil {
		return opened{}, err
	}
	o.level, o.folder, err = access.RequireItem(ctx, tx, auth.CurrentUser(ctx), access.Dashboard, id, o.folderID, need)
	switch {
	// A dashboard the user can't see doesn't exist, as far as they know.
	case errors.Is(err, access.ErrNotFound):
		return opened{}, ErrNotFound
	case errors.Is(err, access.ErrDenied):
		return opened{}, ErrViewOnly
	case err != nil:
		return opened{}, err
	}
	return o, nil
}

// needsFolder checks that the user can change the dashboard's folder, as
// moving and deleting need.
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

// Levels returns the user's access to a dashboard, and to its folder.
func (s *Store) Levels(ctx context.Context, d Dashboard) (item, folder access.Level, err error) {
	return access.Item(ctx, s.pool, auth.CurrentUser(ctx), access.Dashboard, d.ID, d.FolderID)
}

func (s *Store) Get(ctx context.Context, userID, id string) (Dashboard, error) {
	var d Dashboard
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		// The lock keeps the dashboard from moving or changing between the check and the read.
		if _, err := open(ctx, tx, id, access.Viewer, " FOR SHARE"); err != nil {
			return err
		}
		var err error
		d, err = read(ctx, tx, id)
		return err
	})
	if err == nil {
		s.log.Opened(ctx, d.target(), "")
	}
	return d, err
}

// OnDashboard is one of a dashboard's charts, and what running it needs of the
// dashboard.
type OnDashboard struct {
	Chart
	// DashboardFilters are the dashboard's.
	DashboardFilters []Filter
	// Dashboard is for the audit log.
	Dashboard audit.Target
	// Keep is how long its results are kept. Zero is not at all.
	Keep time.Duration
}

// Chart returns one of a dashboard's charts.
func (s *Store) Chart(ctx context.Context, userID, dashboardID, chartID string) (OnDashboard, error) {
	c := OnDashboard{Dashboard: Dashboard{ID: dashboardID}.target()}
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := open(ctx, tx, dashboardID, access.Viewer, " FOR SHARE"); err != nil {
			return err
		}
		var (
			data    []byte
			minutes int32
		)
		if err := tx.QueryRow(ctx, `
			SELECT name, filters, coalesce(cache_minutes, (SELECT dashboard_cache_minutes FROM settings))
			FROM dashboards WHERE id = $1`, dashboardID).Scan(&c.Dashboard.Name, &data, &minutes); err != nil {
			return err
		}
		c.Keep = time.Duration(minutes) * time.Minute
		if err := json.Unmarshal(data, &c.DashboardFilters); err != nil {
			return err
		}
		var err error
		c.Chart, err = scanChart(tx.QueryRow(ctx, `
			SELECT `+chartColumns+`
			FROM dashboard_charts WHERE dashboard_id = $1 AND id = $2`, dashboardID, chartID))
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrChartNotFound
		}
		return err
	})
	if err == nil {
		s.log.Opened(ctx, c.Dashboard, "")
	}
	return c, err
}

func (s *Store) Create(ctx context.Context, userID, folderID string, in Input, cacheMinutes *int32) (Dashboard, error) {
	var d Dashboard
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		// The lock keeps the folder from going away meanwhile.
		if _, err := folders.CanAccess(ctx, tx, folderID, access.Editor, folders.LockShare); err != nil {
			return err
		}
		var id string
		err := tx.QueryRow(ctx, `
			INSERT INTO dashboards (folder_id, name, description, created_by, updated_by, cache_minutes)
			VALUES ($1, $2, $3, $4, $4, $5) RETURNING id`, folderID, in.Name, in.Description, userID, cacheMinutes).Scan(&id)
		if err != nil {
			return err
		}
		ids, err := writeCharts(ctx, tx, id, nil, in.Charts)
		if err != nil {
			return err
		}
		if err := writeTexts(ctx, tx, id, nil, in.Texts); err != nil {
			return err
		}
		if err := writeFilters(ctx, tx, id, ids, in.Filters); err != nil {
			return err
		}
		if d, err = read(ctx, tx, id); err != nil {
			return err
		}
		return folders.Record(ctx, tx, glintv1.AuditAction_AUDIT_ACTION_CONTENT_CREATED, d.target(), folderID)
	})
	return d, constraint(err)
}

// Update replaces a dashboard and all of its charts and text, if it's still at
// the given version, or whatever its version if overwrite is set.
func (s *Store) Update(ctx context.Context, userID, id string, version int64, overwrite bool, in Input) (Dashboard, error) {
	return s.change(ctx, userID, id, func(tx pgx.Tx, o opened) error {
		if !overwrite && o.version != version {
			return ErrConflict
		}
		_, err := tx.Exec(ctx, `
			UPDATE dashboards SET name = $2, description = $3, version = version + 1, updated_by = $4, updated_at = now()
			WHERE id = $1`, id, in.Name, in.Description, userID)
		if err != nil {
			return err
		}
		own, err := remove(ctx, tx, `DELETE FROM dashboard_charts WHERE dashboard_id = $1 RETURNING id`, id)
		if err != nil {
			return err
		}
		ownTexts, err := remove(ctx, tx, `DELETE FROM dashboard_texts WHERE dashboard_id = $1 RETURNING id`, id)
		if err != nil {
			return err
		}
		if err := writeTexts(ctx, tx, id, ownTexts, in.Texts); err != nil {
			return err
		}
		stored, err := writeCharts(ctx, tx, id, own, in.Charts)
		if err != nil {
			return err
		}
		return writeFilters(ctx, tx, id, stored, in.Filters)
	})
}

// UpdateChart changes one of a dashboard's charts, whatever was saved
// meanwhile: the last save wins. Its place stays as it is. Links from the
// dashboard's filters to the chart's filters that are gone, or are now
// another kind, are dropped. It counts as a save of the dashboard, so anyone
// editing the whole dashboard is told before they replace it.
func (s *Store) UpdateChart(ctx context.Context, userID, dashboardID string, c Chart) (Dashboard, error) {
	return s.change(ctx, userID, dashboardID, func(tx pgx.Tx, _ opened) error {
		list := c.Filters
		if list == nil {
			list = []charts.Filter{}
		}
		filtersJSON, err := json.Marshal(list)
		if err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `
			UPDATE dashboard_charts SET title = $3, description = $4, connection_id = nullif($5, '')::uuid, sql = $6,
				config = $7::jsonb, filters = $8::jsonb
			WHERE dashboard_id = $1 AND id = $2`,
			dashboardID, c.ID, c.Title, c.Description, c.ConnectionID, c.SQL, c.Config, string(filtersJSON))
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrChartNotFound
		}
		var data []byte
		if err := tx.QueryRow(ctx, `SELECT filters FROM dashboards WHERE id = $1`, dashboardID).Scan(&data); err != nil {
			return err
		}
		var dashboard []Filter
		if err := json.Unmarshal(data, &dashboard); err != nil {
			return err
		}
		if data, err = json.Marshal(keepLinks(dashboard, c)); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `
			UPDATE dashboards SET filters = $2::jsonb, version = version + 1, updated_by = $3, updated_at = now()
			WHERE id = $1`, dashboardID, string(data), userID)
		return err
	})
}

// keepLinks drops the dashboard filters' links to a chart's filters that it
// no longer has, or that are now another kind.
func keepLinks(dashboard []Filter, c Chart) []Filter {
	kinds := map[string]filters.Kind{}
	for _, f := range c.Filters {
		kinds[f.ID] = f.KindOrDate()
	}
	out := []Filter{}
	for _, f := range dashboard {
		links := []Link{}
		for _, l := range f.Links {
			if kind, ok := kinds[l.FilterID]; l.ChartID != c.ID || (ok && kind == f.Kind) {
				links = append(links, l)
			}
		}
		f.Links = links
		out = append(out, f)
	}
	return out
}

// remove deletes a dashboard's charts or text, before they're written again,
// and returns the ids they had.
func remove(ctx context.Context, tx pgx.Tx, sql, dashboardID string) (map[string]bool, error) {
	rows, err := tx.Query(ctx, sql, dashboardID)
	if err != nil {
		return nil, err
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
	own := map[string]bool{}
	for _, id := range ids {
		own[id] = true
	}
	return own, err
}

// writeTexts adds a dashboard's text. Like a chart, it keeps its id only if it
// was already the dashboard's.
func writeTexts(ctx context.Context, tx pgx.Tx, dashboardID string, own map[string]bool, list []Text) error {
	batch := &pgx.Batch{}
	for _, t := range list {
		id := t.ID
		if !own[id] {
			id = uuid.NewString()
		}
		batch.Queue(`
			INSERT INTO dashboard_texts (id, dashboard_id, markdown, grid_column, grid_row, width, height, padding)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
			id, dashboardID, t.Markdown, t.Place.Column, t.Place.Row, t.Place.Width, t.Place.Height, t.Padding)
	}
	return tx.SendBatch(ctx, batch).Close()
}

// writeCharts adds a dashboard's charts in order. A chart keeps its id if it
// was already the dashboard's, and gets a new one otherwise, so that two
// dashboards never share a chart. It returns the id each chart was stored
// with, by the id it came with.
func writeCharts(ctx context.Context, tx pgx.Tx, dashboardID string, own map[string]bool, list []Chart) (map[string]string, error) {
	batch := &pgx.Batch{}
	stored := map[string]string{}
	for i, c := range list {
		id := c.ID
		if !own[id] {
			id = uuid.NewString()
		}
		if c.ID != "" {
			stored[c.ID] = id
		}
		filters := c.Filters
		if filters == nil {
			filters = []charts.Filter{}
		}
		filtersJSON, err := json.Marshal(filters)
		if err != nil {
			return nil, err
		}
		batch.Queue(`
			INSERT INTO dashboard_charts (id, dashboard_id, position, title, description, connection_id, sql, config,
				grid_column, grid_row, width, height, filters)
			VALUES ($1, $2, $3, $4, $5, nullif($6, '')::uuid, $7, $8::jsonb, $9, $10, $11, $12, $13::jsonb)`,
			id, dashboardID, i, c.Title, c.Description, c.ConnectionID, c.SQL, c.Config,
			c.Place.Column, c.Place.Row, c.Place.Width, c.Place.Height, string(filtersJSON))
	}
	return stored, tx.SendBatch(ctx, batch).Close()
}

// writeFilters saves a dashboard's filters, with their links following the
// charts to the ids they were stored with.
func writeFilters(ctx context.Context, tx pgx.Tx, dashboardID string, stored map[string]string, list []Filter) error {
	out := []Filter{}
	for _, f := range list {
		links := []Link{}
		for _, l := range f.Links {
			links = append(links, Link{ChartID: stored[l.ChartID], FilterID: l.FilterID})
		}
		f.Links = links
		out = append(out, f)
	}
	data, err := json.Marshal(out)
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `UPDATE dashboards SET filters = $2::jsonb WHERE id = $1`, dashboardID, string(data))
	return err
}

// Rename changes a dashboard's name. It counts as a save, so anyone editing
// the dashboard meanwhile is told before they replace it.
func (s *Store) Rename(ctx context.Context, userID, id, name string) (Dashboard, error) {
	return s.change(ctx, userID, id, func(tx pgx.Tx, _ opened) error {
		_, err := tx.Exec(ctx, `
			UPDATE dashboards SET name = $2, version = version + 1, updated_by = $3, updated_at = now() WHERE id = $1`,
			id, name, userID)
		return err
	})
}

// SetCacheMinutes changes how long a dashboard's results are kept, or with nil
// follows the default. What's on it stays as it is, so its version does too.
func (s *Store) SetCacheMinutes(ctx context.Context, userID, id string, minutes *int32) (Dashboard, error) {
	return s.change(ctx, userID, id, func(tx pgx.Tx, _ opened) error {
		_, err := tx.Exec(ctx, `UPDATE dashboards SET cache_minutes = $2 WHERE id = $1`, id, minutes)
		return err
	})
}

// Move puts a dashboard in another folder. Its contents stay as they are, so its version does too.
func (s *Store) Move(ctx context.Context, userID, id, folderID string) (Dashboard, error) {
	return s.change(ctx, userID, id, func(tx pgx.Tx, o opened) error {
		if err := o.needsFolder(); err != nil {
			return err
		}
		if _, err := folders.CanAccess(ctx, tx, folderID, access.Editor, folders.LockShare); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `UPDATE dashboards SET folder_id = $2 WHERE id = $1`, id, folderID)
		return err
	})
}

func (s *Store) change(ctx context.Context, userID, id string, apply func(tx pgx.Tx, o opened) error) (Dashboard, error) {
	var d Dashboard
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
		if d, err = read(ctx, tx, id); err != nil {
			return err
		}
		return recordChange(ctx, tx, before, d)
	})
	return d, constraint(err)
}

// Delete removes a dashboard with its charts and text.
func (s *Store) Delete(ctx context.Context, userID, id string) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		o, err := open(ctx, tx, id, access.Viewer, " FOR UPDATE")
		if err != nil {
			return err
		}
		if err := o.needsFolder(); err != nil {
			return err
		}
		gone := Dashboard{ID: id}
		if err := tx.QueryRow(ctx, `DELETE FROM dashboards WHERE id = $1 RETURNING name`, id).Scan(&gone.Name); err != nil {
			return err
		}
		return folders.Record(ctx, tx, glintv1.AuditAction_AUDIT_ACTION_CONTENT_DELETED, gone.target(), o.folderID)
	})
}

// Sharing returns who a dashboard is shared with, for anyone who can open it.
func (s *Store) Sharing(ctx context.Context, id string) (access.Sharing, error) {
	var out access.Sharing
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		o, err := open(ctx, tx, id, access.Viewer, " FOR SHARE")
		if err != nil {
			return err
		}
		out, err = access.ItemSharing(ctx, tx, access.Dashboard, id, o.folderID, o.level)
		return err
	})
	return out, err
}

// Share replaces who a dashboard is shared with. The user can add, change, or
// remove only grants at or below their own access to it.
func (s *Store) Share(ctx context.Context, id string, grants []access.Grant) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		o, err := open(ctx, tx, id, access.Viewer, " FOR UPDATE")
		if err != nil {
			return err
		}
		return access.SetItemSharing(ctx, tx, auth.CurrentUser(ctx), access.Dashboard, id, o.folderID, o.level, grants)
	})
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
	case pgErr.Code == "23503" && pgErr.ConstraintName == "dashboard_charts_connection_id_fkey":
		return ErrNoConnection
	// A null character, which text and jsonb can't hold.
	case pgErr.Code == "22021" || pgErr.Code == "22P05":
		return ErrUnstorable
	}
	return err
}
