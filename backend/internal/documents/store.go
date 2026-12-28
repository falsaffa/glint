// Package documents keeps documents: write-ups in a folder, with a body of
// Markdown text, rows of charts of their own, and cards linking to other
// items. A document's charts are copies, never links to saved charts, and keep
// the filter values chosen for them. Query results are never saved. See
// docs/specs/20261225120216-documents.md.
package documents

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/access"
	"github.com/falsaffa/glint/backend/internal/audit"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/charts"
	"github.com/falsaffa/glint/backend/internal/folders"
)

var (
	// ErrNotFound means the document doesn't exist, or the user can't see it.
	ErrNotFound = errors.New("no such document")
	// ErrViewOnly means the user can open the document, but not change it.
	ErrViewOnly = errors.New("can only view the document")
	// ErrNeedsFolder means moving or deleting a document, which needs Editor
	// on its folder, by someone who has it only through its own grants.
	ErrNeedsFolder = errors.New("needs editor on the document's folder")
	// ErrConflict means the document was saved since the version the change started from.
	ErrConflict = errors.New("document was saved since")
	// ErrNoConnection means one of the charts' connections doesn't exist.
	ErrNoConnection = errors.New("no such connection")
	// ErrUnstorable means the text holds a character Postgres can't store, such as a null.
	ErrUnstorable = errors.New("text can't be stored")
	// ErrChartNotFound means the document has no such chart.
	ErrChartNotFound = errors.New("no such chart in the document")
	// ErrImageNotFound means an image being saved into a document isn't its
	// own, or was removed or deleted meanwhile.
	ErrImageNotFound = errors.New("no such image for the document")
)

// The kinds of block.
const (
	TextBlock  = "text"
	RowBlock   = "row"
	LinkBlock  = "link"
	TableBlock = "table"
)

// How a table cell's text lines up. Unaligned, it starts where the reader's
// language starts lines.
const (
	AlignLeft   = "left"
	AlignCenter = "center"
	AlignRight  = "right"
)

// The kinds of item a link card can point to.
const (
	LinkChart     = "chart"
	LinkDashboard = "dashboard"
	LinkDocument  = "document"
)

// linkKinds are the access kinds of what link cards point to.
var linkKinds = map[string]access.Kind{LinkChart: access.Chart, LinkDashboard: access.Dashboard, LinkDocument: access.Document}

// Block is one part of a document's body. Only the fields of its kind are set.
type Block struct {
	ID       string `json:"id"` // empty in an input for a new block
	Kind     string `json:"kind"`
	Markdown string `json:"markdown,omitempty"`
	Row      Row    `json:"row,omitzero"`
	Link     Link   `json:"link,omitzero"`
	Table    Table  `json:"table,omitzero"`
}

// Table is a table between a document's text, as table_content keeps it.
type Table struct {
	HeaderRow    bool       `json:"header_row"`
	HeaderColumn bool       `json:"header_column"`
	Rows         []TableRow `json:"rows"`
}

type TableRow struct {
	Cells []TableCell `json:"cells"`
}

type TableCell struct {
	Markdown string `json:"markdown"`
	Align    string `json:"align"` // one of the Align kinds, or empty
}

// Row is one or two figures side by side.
type Row struct {
	Height  int32    `json:"height"` // in pixels
	Split   int32    `json:"split"`  // the left figure's share of the width, in twelfths
	Figures []Figure `json:"figures"`
	// Wide has an image alone in the row take the row's whole width.
	Wide bool `json:"wide,omitempty"`
}

// Figure is what a row shows: a chart or an image, never both.
type Figure struct {
	Chart *Chart `json:"chart,omitempty"`
	Image *Image `json:"image,omitempty"`
}

// Image is a picture saved into a document. Its bytes are in the image
// bucket, and what's known about it in document_images, through
// internal/images.
type Image struct {
	ID          string `json:"id"`
	Description string `json:"description"`
	Caption     string `json:"caption"`
	// These are ignored when saving: the upload set them.
	Width    int32  `json:"width"`
	Height   int32  `json:"height"`
	Size     int64  `json:"size"`
	FileName string `json:"fileName"`
}

// Chart is a chart that belongs to one document.
type Chart struct {
	ID           string          `json:"id"` // empty in an input for a new chart
	Title        string          `json:"title,omitempty"`
	Description  string          `json:"description,omitempty"`
	Caption      string          `json:"caption,omitempty"`
	ConnectionID string          `json:"connectionId,omitempty"` // empty if it was deleted
	SQL          string          `json:"sql,omitempty"`
	Config       string          `json:"config,omitempty"` // JSON
	Filters      []charts.Filter `json:"filters,omitempty"`
	FixedValues  []FixedValue    `json:"fixedValues,omitempty"`
}

// FixedValue is a value for one of a chart's filters, kept with the document.
// It's a value someone chose, never data from a customer's database.
type FixedValue struct {
	FilterID string `json:"filter_id"`
	// Value is the API's FilterValue in JSON, with only its value.
	Value json.RawMessage `json:"value"`
}

// Link is what a link card points to. TargetID is empty once the item is deleted.
type Link struct {
	Kind     string `json:"kind"`
	TargetID string `json:"targetId"`
	// For a chart: the values it's shown with, as a document chart's are.
	FixedValues []FixedValue `json:"fixedValues,omitempty"`
	Caption     string       `json:"caption,omitempty"`
}

// pointsTo is what a link points to, without the values it's shown with.
type pointsTo struct{ kind, id string }

func (l Link) to() pointsTo { return pointsTo{l.Kind, l.TargetID} }

type Document struct {
	ID          string
	FolderID    string
	Name        string
	Description string
	Tags        []string
	Blocks      []Block
	Version     int64
	CreatedBy   string // a name, or empty if they're gone
	CreatedWith string // an AI app's name, or empty
	CreatedAt   time.Time
	UpdatedBy   string
	UpdatedAt   time.Time
}

// Charts returns the document's charts, from top to bottom.
func (d Document) Charts() []Chart {
	return chartsOf(d.Blocks)
}

// Images returns the document's images, from top to bottom.
func (d Document) Images() []Image {
	return imagesOf(d.Blocks)
}

func imagesOf(blocks []Block) []Image {
	var out []Image
	for _, b := range blocks {
		for _, f := range b.Row.Figures {
			if f.Image != nil {
				out = append(out, *f.Image)
			}
		}
	}
	return out
}

func chartsOf(blocks []Block) []Chart {
	var out []Chart
	for _, b := range blocks {
		for _, f := range b.Row.Figures {
			if f.Chart != nil {
				out = append(out, *f.Chart)
			}
		}
	}
	return out
}

// Input is what a document holds, as the user saves it.
type Input struct {
	Name        string
	Description string
	Tags        []string
	Blocks      []Block
}

// Store keeps documents in the Glint database. It checks access to a document
// through its folder and its own grants, with access.Item.
type Store struct {
	pool *pgxpool.Pool
	log  *audit.Writer
}

func NewStore(pool *pgxpool.Pool, log *audit.Writer) *Store {
	return &Store{pool: pool, log: log}
}

func read(ctx context.Context, tx pgx.Tx, id string) (Document, error) {
	var d Document
	err := tx.QueryRow(ctx, `
		SELECT d.id, d.folder_id, d.name, d.description, d.tags, d.version,
			coalesce(cu.name, ''), d.created_with, d.created_at, coalesce(uu.name, ''), d.updated_at
		FROM documents d
		LEFT JOIN users cu ON cu.id = d.created_by
		LEFT JOIN users uu ON uu.id = d.updated_by
		WHERE d.id = $1`, id).Scan(
		&d.ID, &d.FolderID, &d.Name, &d.Description, &d.Tags, &d.Version,
		&d.CreatedBy, &d.CreatedWith, &d.CreatedAt, &d.UpdatedBy, &d.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return Document{}, ErrNotFound
	}
	if err != nil {
		return Document{}, err
	}
	rows, err := tx.Query(ctx, `
		SELECT id, kind, coalesce(markdown, ''), coalesce(height, 0), coalesce(split, 0), wide, coalesce(link_kind, ''),
			coalesce(link_chart_id, link_dashboard_id, link_document_id)::text, coalesce(link_fixed_values, '[]'), link_caption, table_content
		FROM document_blocks WHERE document_id = $1 ORDER BY position`, id)
	if err != nil {
		return Document{}, err
	}
	d.Blocks, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (Block, error) {
		var (
			b      Block
			target *string
			fixed  []byte
			table  []byte
		)
		if err := row.Scan(&b.ID, &b.Kind, &b.Markdown, &b.Row.Height, &b.Row.Split, &b.Row.Wide, &b.Link.Kind, &target, &fixed, &b.Link.Caption, &table); err != nil {
			return b, err
		}
		if target != nil {
			b.Link.TargetID = *target
		}
		if table != nil {
			if err := json.Unmarshal(table, &b.Table); err != nil {
				return b, err
			}
		}
		return b, json.Unmarshal(fixed, &b.Link.FixedValues)
	})
	if err != nil {
		return Document{}, err
	}
	rows, err = tx.Query(ctx, `
		SELECT block_id, slot, `+chartColumns+`
		FROM document_charts WHERE document_id = $1 ORDER BY slot`, id)
	if err != nil {
		return Document{}, err
	}
	type placed struct {
		block  string
		slot   int
		figure Figure
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (placed, error) {
		var p placed
		c, err := scanChart(row, &p.block, &p.slot)
		p.figure.Chart = &c
		return p, err
	})
	if err != nil {
		return Document{}, err
	}
	rows, err = tx.Query(ctx, `
		SELECT block_id, slot, id, description, caption, width, height, size, file_name
		FROM document_images WHERE document_id = $1 AND block_id IS NOT NULL`, id)
	if err != nil {
		return Document{}, err
	}
	pictures, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (placed, error) {
		var (
			p   placed
			img Image
		)
		err := row.Scan(&p.block, &p.slot, &img.ID, &img.Description, &img.Caption, &img.Width, &img.Height, &img.Size, &img.FileName)
		p.figure.Image = &img
		return p, err
	})
	if err != nil {
		return Document{}, err
	}
	list = append(list, pictures...)
	slices.SortFunc(list, func(a, b placed) int { return a.slot - b.slot })
	for i := range d.Blocks {
		b := &d.Blocks[i]
		for _, p := range list {
			if p.block == b.ID {
				b.Row.Figures = append(b.Row.Figures, p.figure)
			}
		}
	}
	return d, nil
}

// chartColumns are what scanChart reads after the columns it's given.
const chartColumns = `id, title, description, caption, coalesce(connection_id::text, ''), sql, config::text, filters, fixed_values`

func scanChart(row pgx.Row, before ...any) (Chart, error) {
	var (
		c              Chart
		filters, fixed []byte
	)
	err := row.Scan(append(before, &c.ID, &c.Title, &c.Description, &c.Caption, &c.ConnectionID, &c.SQL, &c.Config, &filters, &fixed)...)
	if err != nil {
		return Chart{}, err
	}
	if err := json.Unmarshal(filters, &c.Filters); err != nil {
		return Chart{}, err
	}
	return c, json.Unmarshal(fixed, &c.FixedValues)
}

// opened is a document that open found and checked.
type opened struct {
	folderID      string
	version       int64
	level, folder access.Level
}

// open locks a document for the rest of the transaction, and checks that the
// user has at least need on it, through its folder or its own grants.
func open(ctx context.Context, tx pgx.Tx, id string, need access.Level, lock string) (opened, error) {
	var o opened
	err := tx.QueryRow(ctx, `SELECT folder_id, version FROM documents WHERE id = $1`+lock, id).Scan(&o.folderID, &o.version)
	if errors.Is(err, pgx.ErrNoRows) {
		return opened{}, ErrNotFound
	}
	if err != nil {
		return opened{}, err
	}
	o.level, o.folder, err = access.RequireItem(ctx, tx, auth.CurrentUser(ctx), access.Document, id, o.folderID, need)
	switch {
	// A document the user can't see doesn't exist, as far as they know.
	case errors.Is(err, access.ErrNotFound):
		return opened{}, ErrNotFound
	case errors.Is(err, access.ErrDenied):
		return opened{}, ErrViewOnly
	case err != nil:
		return opened{}, err
	}
	return o, nil
}

// needsFolder checks that the user can change the document's folder, as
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

// Levels returns the user's access to a document, and to its folder.
func (s *Store) Levels(ctx context.Context, d Document) (item, folder access.Level, err error) {
	return access.Item(ctx, s.pool, auth.CurrentUser(ctx), access.Document, d.ID, d.FolderID)
}

func (s *Store) Get(ctx context.Context, id string) (Document, error) {
	var d Document
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		// The lock keeps the document from moving or changing between the check and the read.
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

// InDocument is one of a document's charts, and the document, for the audit log.
type InDocument struct {
	Chart
	Document audit.Target
}

// Chart returns one of a document's charts, for someone who can open the
// document.
func (s *Store) Chart(ctx context.Context, documentID, chartID string) (InDocument, error) {
	c := InDocument{Document: Document{ID: documentID}.target()}
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := open(ctx, tx, documentID, access.Viewer, " FOR SHARE"); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, `SELECT name FROM documents WHERE id = $1`, documentID).Scan(&c.Document.Name); err != nil {
			return err
		}
		var err error
		c.Chart, err = scanChart(tx.QueryRow(ctx, `SELECT `+chartColumns+` FROM document_charts WHERE document_id = $1 AND id = $2`, documentID, chartID))
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrChartNotFound
		}
		return err
	})
	if err == nil {
		s.log.Opened(ctx, c.Document, "")
	}
	return c, err
}

func (s *Store) Create(ctx context.Context, userID, folderID, app string, in Input) (Document, error) {
	var d Document
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		// The lock keeps the folder from going away meanwhile.
		if _, err := folders.CanAccess(ctx, tx, folderID, access.Editor, folders.LockShare); err != nil {
			return err
		}
		var id string
		err := tx.QueryRow(ctx, `
			INSERT INTO documents (folder_id, name, description, tags, created_by, created_with, updated_by)
			VALUES ($1, $2, $3, $4, $5, $6, $5) RETURNING id`,
			folderID, in.Name, in.Description, nonNil(in.Tags), userID, app).Scan(&id)
		if err != nil {
			return err
		}
		if err := writeBody(ctx, tx, userID, id, nil, nil, in.Blocks); err != nil {
			return err
		}
		if d, err = read(ctx, tx, id); err != nil {
			return err
		}
		return folders.Record(ctx, tx, glintv1.AuditAction_AUDIT_ACTION_CONTENT_CREATED, d.target(), folderID)
	})
	return d, constraint(err)
}

// Update replaces a document and its whole body, if it's still at the given
// version, or whatever its version if overwrite is set.
func (s *Store) Update(ctx context.Context, userID, id string, version int64, overwrite bool, in Input) (Document, error) {
	return s.change(ctx, userID, id, func(tx pgx.Tx, o opened) error {
		if !overwrite && o.version != version {
			return ErrConflict
		}
		_, err := tx.Exec(ctx, `
			UPDATE documents SET name = $2, description = $3, tags = $4,
				version = version + 1, updated_by = $5, updated_at = now()
			WHERE id = $1`, id, in.Name, in.Description, nonNil(in.Tags), userID)
		if err != nil {
			return err
		}
		ownCharts, err := ids(ctx, tx, `SELECT id FROM document_charts WHERE document_id = $1`, id)
		if err != nil {
			return err
		}
		placed, err := ids(ctx, tx, `SELECT id FROM document_images WHERE document_id = $1 AND block_id IS NOT NULL`, id)
		if err != nil {
			return err
		}
		// Its charts go with its blocks, and its images are taken out of them.
		ownBlocks, err := ids(ctx, tx, `DELETE FROM document_blocks WHERE document_id = $1 RETURNING id`, id)
		if err != nil {
			return err
		}
		if err := writeBody(ctx, tx, userID, id, ownBlocks, ownCharts, in.Blocks); err != nil {
			return err
		}
		// Images it no longer shows are deleted from the bucket in the background.
		_, err = tx.Exec(ctx, `
			UPDATE document_images SET marked_at = now()
			WHERE id = ANY($1) AND block_id IS NULL AND marked_at IS NULL`, slices.Collect(maps.Keys(placed)))
		return err
	})
}

// ids returns the ids a query gives.
func ids(ctx context.Context, tx pgx.Tx, sql, documentID string) (map[string]bool, error) {
	rows, err := tx.Query(ctx, sql, documentID)
	if err != nil {
		return nil, err
	}
	list, err := pgx.CollectRows(rows, pgx.RowTo[string])
	own := map[string]bool{}
	for _, id := range list {
		own[id] = true
	}
	return own, err
}

// writeBody adds a document's blocks in order, with their charts and images.
// A block or chart keeps its id if it was already the document's, and gets a
// new one otherwise, so that two documents never share a chart. An image is
// placed only if it's the document's own, or a copy the user made for it, not
// removed: the service copies others first.
func writeBody(ctx context.Context, tx pgx.Tx, userID, documentID string, ownBlocks, ownCharts map[string]bool, list []Block) error {
	batch := &pgx.Batch{}
	// Which of the batch's queries place an image, which must change one row.
	placing := map[int]bool{}
	for i, b := range list {
		id := b.ID
		if !ownBlocks[id] {
			id = uuid.NewString()
		}
		switch b.Kind {
		case TextBlock:
			batch.Queue(`INSERT INTO document_blocks (id, document_id, position, kind, markdown) VALUES ($1, $2, $3, 'text', $4)`,
				id, documentID, i, b.Markdown)
		case LinkBlock:
			var chartID, dashboardID, docID *string
			if b.Link.TargetID != "" {
				target := b.Link.TargetID
				switch b.Link.Kind {
				case LinkChart:
					chartID = &target
				case LinkDashboard:
					dashboardID = &target
				case LinkDocument:
					docID = &target
				}
			}
			// Only a chart is shown with values.
			var fixed *string
			if b.Link.Kind == LinkChart {
				data, err := json.Marshal(nonNil(b.Link.FixedValues))
				if err != nil {
					return err
				}
				text := string(data)
				fixed = &text
			}
			batch.Queue(`
				INSERT INTO document_blocks (id, document_id, position, kind, link_kind, link_chart_id, link_dashboard_id, link_document_id,
					link_fixed_values, link_caption)
				VALUES ($1, $2, $3, 'link', $4, $5, $6, $7, $8::jsonb, $9)`, id, documentID, i, b.Link.Kind, chartID, dashboardID, docID, fixed,
				b.Link.Caption)
		case TableBlock:
			data, err := json.Marshal(b.Table)
			if err != nil {
				return err
			}
			batch.Queue(`INSERT INTO document_blocks (id, document_id, position, kind, table_content) VALUES ($1, $2, $3, 'table', $4::jsonb)`,
				id, documentID, i, string(data))
		case RowBlock:
			batch.Queue(`INSERT INTO document_blocks (id, document_id, position, kind, height, split, wide) VALUES ($1, $2, $3, 'row', $4, $5, $6)`,
				id, documentID, i, b.Row.Height, b.Row.Split, b.Row.Wide)
			for slot, f := range b.Row.Figures {
				switch {
				case f.Chart != nil:
					if err := queueChart(batch, documentID, id, slot, ownCharts, *f.Chart); err != nil {
						return err
					}
				case f.Image != nil:
					placing[batch.Len()] = true
					batch.Queue(`
						UPDATE document_images SET document_id = $2, block_id = $3, slot = $4, description = $5, caption = $6
						WHERE id = $1 AND (document_id = $2 OR document_id IS NULL AND uploaded_by = $7
							AND NOT EXISTS (SELECT FROM context_images c WHERE c.image_id = document_images.id))
							AND content_type IS NOT NULL AND marked_at IS NULL`,
						f.Image.ID, documentID, id, slot, f.Image.Description, f.Image.Caption, userID)
				}
			}
		}
	}
	results := tx.SendBatch(ctx, batch)
	for i := range batch.Len() {
		tag, err := results.Exec()
		if err != nil {
			results.Close()
			return err
		}
		if placing[i] && tag.RowsAffected() != 1 {
			results.Close()
			return ErrImageNotFound
		}
	}
	return results.Close()
}

func queueChart(batch *pgx.Batch, documentID, blockID string, slot int, own map[string]bool, c Chart) error {
	id := c.ID
	if !own[id] {
		id = uuid.NewString()
	}
	filters, err := json.Marshal(nonNil(c.Filters))
	if err != nil {
		return err
	}
	fixed, err := json.Marshal(nonNil(c.FixedValues))
	if err != nil {
		return err
	}
	batch.Queue(`
		INSERT INTO document_charts (id, document_id, block_id, slot, title, description, caption, connection_id, sql, config,
			filters, fixed_values)
		VALUES ($1, $2, $3, $4, $5, $6, $7, nullif($8, '')::uuid, $9, $10::jsonb, $11::jsonb, $12::jsonb)`,
		id, documentID, blockID, slot, c.Title, c.Description, c.Caption, c.ConnectionID, c.SQL, c.Config,
		string(filters), string(fixed))
	return nil
}

func nonNil[T any](list []T) []T {
	if list == nil {
		return []T{}
	}
	return list
}

// Rename changes a document's name. It counts as a save, so anyone editing
// the document meanwhile is told before they replace it.
func (s *Store) Rename(ctx context.Context, userID, id, name string) (Document, error) {
	return s.change(ctx, userID, id, func(tx pgx.Tx, _ opened) error {
		_, err := tx.Exec(ctx, `
			UPDATE documents SET name = $2, version = version + 1, updated_by = $3, updated_at = now() WHERE id = $1`,
			id, name, userID)
		return err
	})
}

// Move puts a document in another folder. Its contents stay as they are, so its version does too.
func (s *Store) Move(ctx context.Context, userID, id, folderID string) (Document, error) {
	return s.change(ctx, userID, id, func(tx pgx.Tx, o opened) error {
		if err := o.needsFolder(); err != nil {
			return err
		}
		if _, err := folders.CanAccess(ctx, tx, folderID, access.Editor, folders.LockShare); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `UPDATE documents SET folder_id = $2 WHERE id = $1`, id, folderID)
		return err
	})
}

func (s *Store) change(ctx context.Context, userID, id string, apply func(tx pgx.Tx, o opened) error) (Document, error) {
	var d Document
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

// Delete removes a document with its charts. Its images are marked, by a
// trigger, and deleted from the bucket in the background.
func (s *Store) Delete(ctx context.Context, userID, id string) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		o, err := open(ctx, tx, id, access.Viewer, " FOR UPDATE")
		if err != nil {
			return err
		}
		if err := o.needsFolder(); err != nil {
			return err
		}
		gone := Document{ID: id}
		if err := tx.QueryRow(ctx, `DELETE FROM documents WHERE id = $1 RETURNING name`, id).Scan(&gone.Name); err != nil {
			return err
		}
		return folders.Record(ctx, tx, glintv1.AuditAction_AUDIT_ACTION_CONTENT_DELETED, gone.target(), o.folderID)
	})
}

// Sharing returns who a document is shared with, for anyone who can open it.
func (s *Store) Sharing(ctx context.Context, id string) (access.Sharing, error) {
	var out access.Sharing
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		o, err := open(ctx, tx, id, access.Viewer, " FOR SHARE")
		if err != nil {
			return err
		}
		out, err = access.ItemSharing(ctx, tx, access.Document, id, o.folderID, o.level)
		return err
	})
	return out, err
}

// Share replaces who a document is shared with. The user can add, change, or
// remove only grants at or below their own access to it.
func (s *Store) Share(ctx context.Context, id string, grants []access.Grant) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		o, err := open(ctx, tx, id, access.Viewer, " FOR UPDATE")
		if err != nil {
			return err
		}
		return access.SetItemSharing(ctx, tx, auth.CurrentUser(ctx), access.Document, id, o.folderID, o.level, grants)
	})
}

// constraint turns a broken database constraint into an error that says why.
func constraint(err error) error {
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) {
		return err
	}
	switch {
	case pgErr.Code == "23503" && pgErr.ConstraintName == "document_charts_connection_id_fkey":
		return ErrNoConnection
	// A link card to an item deleted since it was checked.
	case pgErr.Code == "23503" && (pgErr.ConstraintName == "document_blocks_link_chart_id_fkey" ||
		pgErr.ConstraintName == "document_blocks_link_dashboard_id_fkey" ||
		pgErr.ConstraintName == "document_blocks_link_document_id_fkey"):
		return ErrLinkGone
	// A null character, which text and jsonb can't hold.
	case pgErr.Code == "22021" || pgErr.Code == "22P05":
		return ErrUnstorable
	}
	return err
}
