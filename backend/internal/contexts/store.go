// Package contexts keeps what the organization's words mean and how its numbers
// are worked out, and gives that to whoever queries its data. See
// docs/specs/20261224090028-context.md. Its entries, their SQL, and what's
// looked up are never logged.
package contexts

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/text/unicode/norm"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/access"
	"github.com/falsaffa/glint/backend/internal/chartcolors"
	"github.com/falsaffa/glint/backend/internal/charts"
	"github.com/falsaffa/glint/backend/internal/images"
	"github.com/falsaffa/glint/backend/internal/notify"
)

// maxEntries is the most entries the organization can have, and maxOwned the
// most that one person can have of their own.
const maxEntries, maxOwned = 1000, 200

var (
	ErrNotFound = errors.New("no such entry")
	// ErrConflict means the entry was saved since the version the change started from.
	ErrConflict = errors.New("entry was saved since")
	// ErrNoConnection means it names a connection that doesn't exist.
	ErrNoConnection = errors.New("no such connection")
	ErrFull         = errors.New("too many entries")
	ErrOwnFull      = errors.New("too many of someone's own entries")
	// ErrUnstorable means the text holds a character Postgres can't store, such as a null.
	ErrUnstorable = errors.New("text can't be stored")
)

// TakenError means another entry has one of the names, somewhere both apply.
type TakenError struct {
	// Name is the one that's taken. By and ID are of the entry that has it.
	Name, By, ID string
	// Own is whether that's the person's own entry, not the organization's.
	Own bool
}

func (e *TakenError) Error() string { return fmt.Sprintf("the name %q is taken", e.Name) }

// Type is what kind of thing an entry says.
type Type string

const (
	Glossary   Type = "glossary"
	SegmentOf  Type = "segment"
	Metric     Type = "metric"
	Note       Type = "note"
	Preference Type = "preference"
)

// defines says whether the type gives words a meaning, so that no two entries
// can share a name.
func (t Type) defines() bool { return t == Glossary || t == SegmentOf || t == Metric }

// like says whether two entries of these types would be about the same thing,
// if they shared a name.
func (t Type) like(o Type) bool { return t == o || t.defines() && o.defines() }

// Status is how sure an entry is.
type Status string

const (
	// Inferred means an AI app worked it out, and nobody has confirmed it.
	Inferred Status = "inferred"
	// Confirmed means its owner said it, wrote it, or agreed to it.
	Confirmed Status = "confirmed"
	// Approved is every entry of the organization's.
	Approved Status = "approved"
)

// Table is a table of a connection.
type Table struct {
	ConnectionID string `json:"connectionId"`
	Schema       string `json:"schema"`
	Name         string `json:"name"`
}

func (t Table) String() string { return t.Schema + "." + t.Name }

// Segment is a segment's condition on a table. Its connection is empty if it
// was deleted.
type Segment struct {
	Table
	Condition string `json:"condition"`
}

// Chart is a metric's chart. Its connection is empty if it was deleted.
type Chart struct {
	ConnectionID string          `json:"connectionId"`
	SQL          string          `json:"sql"`
	Config       string          `json:"config"`
	Filters      []charts.Filter `json:"filters"`
	AddsUp       bool            `json:"addsUp"`
	// Period is how long each one on X is, such as "month". Empty if the chart
	// isn't by date.
	Period string `json:"period,omitempty"`
}

// Content is what an entry says. Each version of it is kept as JSON.
type Content struct {
	Type       Type     `json:"type"`
	Name       string   `json:"name"`
	OtherNames []string `json:"otherNames"`
	Meaning    string   `json:"meaning"`
	// Everywhere is whether it's true on every connection. Otherwise it applies
	// on those in Connections.
	Everywhere  bool      `json:"everywhere"`
	Connections []string  `json:"connections"`
	Segments    []Segment `json:"segments,omitempty"`
	Charts      []Chart   `json:"charts,omitempty"`
	// Tables are those a note names, a segment's, or those a metric's SQL reads.
	Tables []Table `json:"tables,omitempty"`
	// Attachments are in the order that people put them in.
	Attachments []Attachment `json:"attachments,omitempty"`
}

// names are all the names it goes by.
func (c Content) names() []string { return append([]string{c.Name}, c.OtherNames...) }

// appliesOn says whether it holds on a connection.
func (c Content) appliesOn(connectionID string) bool {
	return c.Everywhere || slices.Contains(c.Connections, connectionID)
}

// meets says whether there's a connection that both apply on, even one that's
// only added later.
func (c Content) meets(o Content) bool {
	switch {
	case c.Everywhere:
		return o.Everywhere || len(o.Connections) > 0
	case o.Everywhere:
		return len(c.Connections) > 0
	}
	return slices.ContainsFunc(c.Connections, func(id string) bool { return slices.Contains(o.Connections, id) })
}

// covers says whether this applies on every connection that another does.
func (c Content) covers(o Content) bool {
	return c.Everywhere || !o.Everywhere && !slices.ContainsFunc(o.Connections, func(id string) bool { return !slices.Contains(c.Connections, id) })
}

// sharesName says whether both go by one name.
func (c Content) sharesName(o Content) bool {
	return slices.ContainsFunc(c.names(), func(a string) bool {
		return slices.ContainsFunc(o.names(), func(b string) bool { return sameName(a) == sameName(b) })
	})
}

// Entry is something in the organization's context, or in one person's own.
type Entry struct {
	ID string
	// OwnerID is empty for the organization's. Owner is their name.
	OwnerID, Owner string
	Status         Status
	Content
	// overrulers are the organization's entries by one of its names, which are
	// used instead of it where they apply. Only a person's own has any.
	overrulers []Entry
	Version    int64
	UpdatedBy  string // a name, or empty if they're gone
	UpdatedAt  time.Time
	// Gone are its tables that the last schema sync didn't find.
	Gone []Table
	// Suggested is whether a suggestion about it waits for an admin.
	Suggested bool
	// ArchivedAt is nil while it's in use. ArchivedBy is a name, or empty if
	// they're gone.
	ArchivedAt *time.Time
	ArchivedBy string
}

// overruledOn says whether the organization's entry is used instead on a
// connection. Without one, it says whether that's so wherever this applies.
func (e Entry) overruledOn(connectionID string) bool {
	return slices.ContainsFunc(e.overrulers, func(o Entry) bool {
		if connectionID == "" {
			return o.covers(e.Content)
		}
		return o.appliesOn(connectionID)
	})
}

// Version is an entry as it was saved.
type Version struct {
	Number int64
	Content
	Reason  string
	SavedBy string // a name, or empty if they're gone
	SavedAt time.Time
	// SuggestedBy is whose suggestion it was, if an admin approved someone's.
	SuggestedBy string
	App         string
	// ApprovedApp is the AI app they approved it through, or empty.
	ApprovedApp string
	// Event is what it was saved for: "saved", "archived", or "restored".
	Event string
}

// saving is who saves a version of an entry, and why.
type saving struct {
	userID, reason string
	// actor is the same person, as whoever is told about it reads.
	actor notify.Actor
	// suggestedBy is the ID of whoever's suggestion it was, or empty.
	suggestedBy, app string
	// approvedApp is the AI app that an admin approved it through, or empty.
	approvedApp string
	// detail is more for the audit log, such as whose suggestion it was.
	detail string
	// owner and status are for someone's own entry. The organization's have none.
	owner  string
	status Status
}

// Reader is whoever entries are read for. They get the organization's, and
// their own.
type Reader struct {
	UserID string
	// Everyones also gets everyone else's own, for an admin on the website.
	Everyones bool
	// Archived also gets those that were archived, for the website.
	Archived bool
}

// Store keeps the organization's context in the Glint database. It checks no
// access: the service does.
type Store struct {
	pool *pgxpool.Pool
}

func NewStore(pool *pgxpool.Pool) *Store { return &Store{pool: pool} }

// List returns every entry that someone can read, by name. Neither it nor Get
// reads what attachments hold, which fill does.
func (s *Store) List(ctx context.Context, by Reader) ([]Entry, error) { return s.read(ctx, by, nil) }

// Get returns the entries with these IDs that someone can read, in that order.
func (s *Store) Get(ctx context.Context, by Reader, ids ...string) ([]Entry, error) {
	list, err := s.read(ctx, by, ids)
	if err != nil {
		return nil, err
	}
	var out []Entry
	for _, id := range ids {
		if i := slices.IndexFunc(list, func(e Entry) bool { return e.ID == id }); i >= 0 {
			out = append(out, list[i])
		}
	}
	return out, nil
}

// About returns the entries about any table of a connection, by name.
func (s *Store) About(ctx context.Context, by Reader, connectionID string) ([]Entry, error) {
	rows, err := s.pool.Query(ctx, `SELECT DISTINCT entry_id::text FROM context_tables WHERE connection_id = $1`, connectionID)
	if err != nil {
		return nil, err
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil || len(ids) == 0 {
		return nil, err
	}
	return s.read(ctx, by, ids)
}

func (s *Store) read(ctx context.Context, by Reader, ids []string) (list []Entry, err error) {
	// One snapshot, in case an entry is saved between the queries.
	options := pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}
	err = pgx.BeginTxFunc(ctx, s.pool, options, func(tx pgx.Tx) error {
		list, err = load(ctx, tx, by, ids)
		return err
	})
	return list, err
}

// load reads entries by name: those with these IDs, or all if ids is nil.
func load(ctx context.Context, q access.Querier, by Reader, ids []string) ([]Entry, error) {
	rows, err := q.Query(ctx, `
		SELECT e.id::text, e.type, e.name, e.other_names, e.meaning, e.everywhere, e.version, coalesce(u.name, ''), e.updated_at,
			ARRAY(SELECT c.connection_id::text FROM context_connections c WHERE c.entry_id = e.id ORDER BY 1),
			EXISTS (SELECT 1 FROM context_suggestions s WHERE s.entry_id = e.id AND s.status = 'open'),
			coalesce(o.id::text, ''), coalesce(o.name, ''), e.status, e.archived_at, coalesce(a.name, '')
		FROM context_entries e
		LEFT JOIN users u ON u.id = e.updated_by
		LEFT JOIN users o ON o.id = e.owner_id
		LEFT JOIN users a ON a.id = e.archived_by
		WHERE ($1::uuid[] IS NULL OR e.id = ANY($1::uuid[])) AND (e.owner_id IS NULL OR e.owner_id::text = $2 OR $3)
			AND (e.archived_at IS NULL OR $4)
		ORDER BY lower(e.name), e.owner_id IS NOT NULL, lower(o.name), e.id`, ids, by.UserID, by.Everyones, by.Archived)
	if err != nil {
		return nil, err
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Entry, error) {
		var e Entry
		err := row.Scan(&e.ID, &e.Type, &e.Name, &e.OtherNames, &e.Meaning, &e.Everywhere, &e.Version, &e.UpdatedBy, &e.UpdatedAt, &e.Connections, &e.Suggested,
			&e.OwnerID, &e.Owner, &e.Status, &e.ArchivedAt, &e.ArchivedBy)
		return e, err
	})
	if err != nil {
		return nil, err
	}
	if slices.ContainsFunc(list, func(e Entry) bool { return e.OwnerID != "" }) {
		organizations, err := named(ctx, q, "")
		if err != nil {
			return nil, err
		}
		for i := range list {
			for _, o := range organizations {
				if e := &list[i]; e.OwnerID != "" && e.ArchivedAt == nil && e.Type != Preference && e.Type.like(o.Type) && e.meets(o.Content) && e.sharesName(o.Content) {
					e.overrulers = append(e.overrulers, o)
				}
			}
		}
	}
	index := make(map[string]*Entry, len(list))
	for i := range list {
		index[list[i].ID] = &list[i]
	}
	// An entry that isn't in the list was saved in the meantime.
	each := func(sql string, id *string, into []any, add func(e *Entry) error) error {
		rows, err := q.Query(ctx, sql, ids)
		if err != nil {
			return err
		}
		_, err = pgx.ForEachRow(rows, append([]any{id}, into...), func() error {
			if e := index[*id]; e != nil {
				return add(e)
			}
			return nil
		})
		return err
	}
	var (
		id            string
		seg           Segment
		chart         Chart
		chosenFilters string
		table         Table
		gone          bool
	)
	if err := each(`
		SELECT entry_id::text, coalesce(connection_id::text, ''), schema_name, table_name, condition FROM context_segments
		WHERE $1::uuid[] IS NULL OR entry_id = ANY($1::uuid[]) ORDER BY entry_id, position`,
		&id, []any{&seg.ConnectionID, &seg.Schema, &seg.Name, &seg.Condition}, func(e *Entry) error {
			e.Segments = append(e.Segments, seg)
			return nil
		}); err != nil {
		return nil, err
	}
	if err := each(`
		SELECT entry_id::text, coalesce(connection_id::text, ''), sql, config::text, filters::text, adds_up, period FROM context_charts
		WHERE $1::uuid[] IS NULL OR entry_id = ANY($1::uuid[]) ORDER BY entry_id, position`,
		&id, []any{&chart.ConnectionID, &chart.SQL, &chart.Config, &chosenFilters, &chart.AddsUp, &chart.Period}, func(e *Entry) error {
			c := chart
			c.Filters = nil
			e.Charts = append(e.Charts, c)
			return json.Unmarshal([]byte(chosenFilters), &e.Charts[len(e.Charts)-1].Filters)
		}); err != nil {
		return nil, err
	}
	err = each(`
		SELECT t.entry_id::text, t.connection_id::text, t.schema_name, t.table_name, s.id IS NULL
		FROM context_tables t
		LEFT JOIN source_tables s ON s.connection_id = t.connection_id AND s.schema_name = t.schema_name
			AND s.name = t.table_name AND s.removed_at IS NULL
		WHERE $1::uuid[] IS NULL OR t.entry_id = ANY($1::uuid[])
		ORDER BY t.entry_id, t.connection_id, t.schema_name, t.table_name`,
		&id, []any{&table.ConnectionID, &table.Schema, &table.Name, &gone}, func(e *Entry) error {
			e.Tables = append(e.Tables, table)
			if gone {
				e.Gone = append(e.Gone, table)
			}
			return nil
		})
	if err != nil {
		return nil, err
	}
	var a Attachment
	err = each(`
		SELECT entry_id::text, id::text, kind, name, description, titles, connection_ids, fingerprint FROM context_attachments
		WHERE $1::uuid[] IS NULL OR entry_id = ANY($1::uuid[]) ORDER BY entry_id, position`,
		&id, []any{&a.ID, &a.Kind, &a.Name, &a.Description, &a.Titles, &a.Connections, &a.Fingerprint}, func(e *Entry) error {
			next := a
			next.Titles, next.Connections = slices.Clone(a.Titles), slices.Clone(a.Connections)
			e.Attachments = append(e.Attachments, next)
			return nil
		})
	return list, err
}

// fill reads what an entry's attachments hold, which saving it again needs. It
// says ErrConflict if they were changed since the entry was read.
func (s *Store) fill(ctx context.Context, e *Entry) error {
	if len(e.Attachments) == 0 {
		return nil
	}
	rows, err := s.pool.Query(ctx, `SELECT id::text, fingerprint, content FROM context_attachments WHERE entry_id = $1`, e.ID)
	if err != nil {
		return err
	}
	var (
		id, fingerprint string
		content         []byte
	)
	if _, err := pgx.ForEachRow(rows, []any{&id, &fingerprint, &content}, func() error {
		for i := range e.Attachments {
			if a := &e.Attachments[i]; a.ID == id && a.Fingerprint == fingerprint {
				a.Holds = &Held{}
				return json.Unmarshal(content, a.Holds)
			}
		}
		return nil
	}); err != nil {
		return err
	}
	if slices.ContainsFunc(e.Attachments, func(a Attachment) bool { return a.Holds == nil }) {
		return ErrConflict
	}
	return nil
}

// withoutHeld is SQL for an entry's content as JSON, without what its
// attachments hold, which can be large.
func withoutHeld(column string) string {
	return `CASE WHEN ` + column + ` ? 'attachments' THEN jsonb_set(` + column + `, '{attachments}',
		(SELECT jsonb_agg(a.one - 'content' ORDER BY a.at) FROM jsonb_array_elements(` + column + `->'attachments') WITH ORDINALITY a (one, at)))
		ELSE ` + column + ` END`
}

// Create adds an entry, and returns its ID. from is someone's own entry that it
// came from, which is archived, or empty.
func (s *Store) Create(ctx context.Context, by saving, c Content, from string) (id string, err error) {
	err = s.locked(ctx, func(tx pgx.Tx) error {
		if id, err = create(ctx, tx, by, c); err != nil {
			return err
		}
		if from == "" {
			if by.owner != "" {
				return nil
			}
			return record(ctx, tx, glintv1.AuditAction_AUDIT_ACTION_CONTENT_CREATED, aboutEntry(id, c.Name), "")
		}
		var ownerID, owner, name string
		err := tx.QueryRow(ctx, `
			SELECT u.id::text, u.name, e.name FROM context_entries e JOIN users u ON u.id = e.owner_id
			WHERE e.id = $1 AND e.archived_at IS NULL`, from).Scan(&ownerID, &owner, &name)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if _, err := archiveShared(ctx, tx, by.userID, ownerID, from); err != nil {
			return err
		}
		if err := record(ctx, tx, glintv1.AuditAction_AUDIT_ACTION_CONTENT_CREATED, aboutEntry(id, c.Name), ownerID, "From "+owner+"'s own"); err != nil {
			return err
		}
		return notify.One(ctx, tx, by.actor, ownerID, notify.Event{
			Title:  fmt.Sprintf("%s added your %s for everyone", by.actor.Name, name),
			Detail: ownRemoved,
			Target: notify.Target{Kind: notify.Context, ID: id},
		})
	})
	return id, err
}

// ownRemoved says what became of someone's own entry.
const ownRemoved = "It's the organization's now, so your own was archived."

// archiveShared archives someone's own entry that became the organization's,
// and says whether it was still in use.
func archiveShared(ctx context.Context, tx pgx.Tx, userID, ownerID, id string) (bool, error) {
	err := archive(ctx, tx, saving{userID: userID, owner: ownerID, reason: "It's the organization's now"}, id, nil)
	if errors.Is(err, ErrNotFound) {
		return false, nil
	}
	return err == nil, err
}

// savedAs is the status that an entry gets.
func (by saving) savedAs() Status {
	if by.owner == "" {
		return Approved
	}
	return by.status
}

// checkRoom refuses one more entry in use than the most there can be, for the
// organization, or for a person.
func checkRoom(ctx context.Context, tx pgx.Tx, owner string) error {
	var count int
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM context_entries WHERE coalesce(owner_id::text, '') = $1 AND archived_at IS NULL`, owner).Scan(&count); err != nil {
		return err
	}
	switch {
	case owner == "" && count >= maxEntries:
		return ErrFull
	case owner != "" && count >= maxOwned:
		return ErrOwnFull
	}
	return nil
}

func create(ctx context.Context, tx pgx.Tx, by saving, c Content) (id string, err error) {
	if err := checkNames(ctx, tx, by.owner, "", c); err != nil {
		return "", err
	}
	if err := checkRoom(ctx, tx, by.owner); err != nil {
		return "", err
	}
	if err := tx.QueryRow(ctx, `
		INSERT INTO context_entries (type, name, other_names, meaning, everywhere, created_by, updated_by, owner_id, status)
		VALUES ($1, $2, $3, $4, $5, $6, $6, nullif($7, '')::uuid, $8) RETURNING id::text`,
		c.Type, c.Name, notNil(c.OtherNames), c.Meaning, c.Everywhere, by.userID, by.owner, by.savedAs()).Scan(&id); err != nil {
		return "", err
	}
	return id, write(ctx, tx, by, id, 1, c)
}

// Update replaces what an entry says. version is the one the change started from.
func (s *Store) Update(ctx context.Context, by saving, id string, version int64, c Content) error {
	return s.locked(ctx, func(tx pgx.Tx) error { return update(ctx, tx, by, id, version, c) })
}

func update(ctx context.Context, tx pgx.Tx, by saving, id string, version int64, c Content) error {
	if err := lockVersion(ctx, tx, by.owner, id, version); err != nil {
		return err
	}
	if err := checkNames(ctx, tx, by.owner, id, c); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `
		UPDATE context_entries
		SET type = $2, name = $3, other_names = $4, meaning = $5, everywhere = $6, version = version + 1, updated_by = $7, updated_at = now(), status = $8
		WHERE id = $1`, id, c.Type, c.Name, notNil(c.OtherNames), c.Meaning, c.Everywhere, by.userID, by.savedAs()); err != nil {
		return err
	}
	for _, table := range []string{"context_connections", "context_segments", "context_charts", "context_tables", "context_attachments"} {
		if _, err := tx.Exec(ctx, `DELETE FROM `+table+` WHERE entry_id = $1`, id); err != nil {
			return err
		}
	}
	if by.owner == "" {
		if err := recordUpdate(ctx, tx, by, id, version, c); err != nil {
			return err
		}
	}
	return write(ctx, tx, by, id, version+1, c)
}

// Confirm marks someone's own entry as confirmed, as it is.
func (s *Store) Confirm(ctx context.Context, owner, id string, version int64) error {
	return s.locked(ctx, func(tx pgx.Tx) error {
		if err := lockVersion(ctx, tx, owner, id, version); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `UPDATE context_entries SET status = 'confirmed' WHERE id = $1`, id)
		return err
	})
}

// lockVersion keeps an entry as it is until the transaction ends. It refuses if
// this isn't the latest version. owner is whose it has to be, or empty for the
// organization's.
func lockVersion(ctx context.Context, tx pgx.Tx, owner, id string, version int64) error {
	var current int64
	err := tx.QueryRow(ctx, `SELECT version FROM context_entries WHERE id = $1 AND coalesce(owner_id::text, '') = $2 AND archived_at IS NULL FOR UPDATE`, id, owner).Scan(&current)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return ErrNotFound
	case err != nil:
		return err
	case current != version:
		return ErrConflict
	}
	return nil
}

// locked runs a transaction that saves entries, one at a time, so that two
// people can't take the same name at once.
func (s *Store) locked(ctx context.Context, save func(pgx.Tx) error) error {
	return storeError(pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('glint.context'))`); err != nil {
			return err
		}
		return save(tx)
	}))
}

// write saves everything about an entry that isn't in context_entries.
func write(ctx context.Context, tx pgx.Tx, by saving, id string, version int64, c Content) error {
	content, err := json.Marshal(c)
	if err != nil {
		return err
	}
	batch := &pgx.Batch{}
	for _, connection := range c.Connections {
		batch.Queue(`INSERT INTO context_connections (entry_id, connection_id) VALUES ($1, $2)`, id, connection)
	}
	for i, seg := range c.Segments {
		batch.Queue(`
			INSERT INTO context_segments (entry_id, position, connection_id, schema_name, table_name, condition)
			VALUES ($1, $2, $3, $4, $5, $6)`, id, i, seg.ConnectionID, seg.Schema, seg.Name, seg.Condition)
	}
	for i, chart := range c.Charts {
		filters, err := json.Marshal(notNil(chart.Filters))
		if err != nil {
			return err
		}
		batch.Queue(`
			INSERT INTO context_charts (entry_id, position, connection_id, sql, config, filters, adds_up, period)
			VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8)`, id, i, chart.ConnectionID, chart.SQL, chart.Config, string(filters), chart.AddsUp, chart.Period)
	}
	for _, t := range c.Tables {
		batch.Queue(`INSERT INTO context_tables (entry_id, connection_id, schema_name, table_name) VALUES ($1, $2, $3, $4)`,
			id, t.ConnectionID, t.Schema, t.Name)
	}
	for i, a := range c.Attachments {
		if a.Holds == nil {
			return errors.New("an attachment was saved without being read in full")
		}
		held, err := json.Marshal(a.Holds)
		if err != nil {
			return err
		}
		batch.Queue(`
			INSERT INTO context_attachments (entry_id, position, id, kind, name, description, titles, connection_ids, fingerprint, content)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)`,
			id, i, a.ID, a.Kind, a.Name, a.Description, notNil(a.Titles), notNil(a.Connections), a.Fingerprint, string(held))
	}
	if err := images.Keep(ctx, tx, id, "", c.imageIDs()); err != nil {
		return err
	}
	batch.Queue(`
		INSERT INTO context_versions (entry_id, version, content, reason, saved_by, suggested_by, app, approved_app)
		VALUES ($1, $2, $3::jsonb, $4, $5, nullif($6, '')::uuid, $7, $8)`,
		id, version, string(content), by.reason, by.userID, by.suggestedBy, by.app, by.approvedApp)
	return tx.SendBatch(ctx, batch).Close()
}

// checkNames refuses names that another definition has where both apply, so
// that a word means one thing in each place. Someone's own entry also can't
// take a name of the organization's, unless it had that name first.
func checkNames(ctx context.Context, tx pgx.Tx, owner, id string, c Content) error {
	if owner == "" && !c.Type.defines() {
		return nil
	}
	others, err := named(ctx, tx, owner)
	if err != nil {
		return err
	}
	var had []string
	taken := map[string]TakenError{}
	for _, o := range others {
		if o.ID == id {
			had = o.names()
			continue
		}
		// Several of the organization's notes can share a name.
		if !c.Type.like(o.Type) || o.OwnerID == "" && !o.Type.defines() || !c.meets(o.Content) {
			continue
		}
		for _, name := range o.names() {
			taken[sameName(name)] = TakenError{By: o.Name, ID: o.ID, Own: o.OwnerID != ""}
		}
	}
	for _, name := range c.names() {
		by, ok := taken[sameName(name)]
		kept := owner != "" && !by.Own && slices.ContainsFunc(had, func(h string) bool { return sameName(h) == sameName(name) })
		if ok && !kept {
			by.Name = name
			return &by
		}
	}
	return nil
}

// named reads the names of the organization's entries and where they apply, and
// those of someone's own, if owner isn't empty.
func named(ctx context.Context, q access.Querier, owner string) ([]Entry, error) {
	rows, err := q.Query(ctx, `
		SELECT e.id::text, coalesce(e.owner_id::text, ''), e.type, e.name, e.other_names, e.everywhere,
			ARRAY(SELECT c.connection_id::text FROM context_connections c WHERE c.entry_id = e.id)
		FROM context_entries e WHERE (e.owner_id IS NULL OR e.owner_id::text = $1) AND e.archived_at IS NULL
		ORDER BY e.owner_id IS NOT NULL, lower(e.name), e.id`, owner)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Entry, error) {
		var e Entry
		err := row.Scan(&e.ID, &e.OwnerID, &e.Type, &e.Name, &e.OtherNames, &e.Everywhere, &e.Connections)
		return e, err
	})
}

// sameName is equal for names that differ only in capitals and spacing.
func sameName(name string) string {
	return strings.ToLower(strings.Join(strings.Fields(norm.NFKC.String(name)), " "))
}

// Delete deletes an entry for good, with its history and the suggestions about
// it. Those still waiting are closed when an entry is archived. If this one
// wasn't, whoever made them is told.
func (s *Store) Delete(ctx context.Context, by saving, id string) error {
	return s.locked(ctx, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT DISTINCT suggested_by::text FROM context_suggestions
			WHERE entry_id = $1 AND status = 'open' AND suggested_by IS NOT NULL`, id)
		if err != nil {
			return err
		}
		owners, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			return err
		}
		var name string
		err = tx.QueryRow(ctx, `DELETE FROM context_entries WHERE id = $1 AND coalesce(owner_id::text, '') = $2 RETURNING name`, id, by.owner).Scan(&name)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil || by.owner != "" {
			return err
		}
		if err := record(ctx, tx, glintv1.AuditAction_AUDIT_ACTION_CONTENT_DELETED, aboutEntry(id, name), ""); err != nil {
			return err
		}
		for _, owner := range owners {
			if err := notify.One(ctx, tx, by.actor, owner, notify.Event{
				Title:  fmt.Sprintf("%s deleted %s", by.actor.Name, name),
				Detail: "Your suggestion about it went too.",
				Target: notify.Target{Kind: notify.Context},
			}); err != nil {
				return err
			}
		}
		return nil
	})
}

// Versions returns an entry's history, the latest first, without what
// attachments hold.
func (s *Store) Versions(ctx context.Context, id string) ([]Version, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT v.version, `+withoutHeld("v.content")+`, v.reason, coalesce(u.name, ''), v.saved_at, coalesce(o.name, ''), v.app, v.approved_app, v.event
		FROM context_versions v LEFT JOIN users u ON u.id = v.saved_by LEFT JOIN users o ON o.id = v.suggested_by
		WHERE v.entry_id = $1 ORDER BY v.version DESC`, id)
	if err != nil {
		return nil, err
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Version, error) {
		var (
			v       Version
			content []byte
		)
		if err := row.Scan(&v.Number, &content, &v.Reason, &v.SavedBy, &v.SavedAt, &v.SuggestedBy, &v.App, &v.ApprovedApp, &v.Event); err != nil {
			return v, err
		}
		return v, json.Unmarshal(content, &v.Content)
	})
	if err == nil && len(list) == 0 {
		return nil, ErrNotFound
	}
	return list, err
}

// Colors returns the organization's chart colors.
func (s *Store) Colors(ctx context.Context) (chartcolors.Colors, error) {
	return chartcolors.Get(ctx, s.pool)
}

// ConnectionNames returns every connection's name, by its ID.
func (s *Store) ConnectionNames(ctx context.Context) (map[string]string, error) {
	rows, err := s.pool.Query(ctx, `SELECT id::text, name FROM connections`)
	if err != nil {
		return nil, err
	}
	var id, name string
	out := map[string]string{}
	_, err = pgx.ForEachRow(rows, []any{&id, &name}, func() error {
		out[id] = name
		return nil
	})
	return out, err
}

// storeError turns a broken database constraint into an error that says why.
func storeError(err error) error {
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) {
		return err
	}
	switch {
	case pgErr.Code == "23503" && strings.Contains(pgErr.ConstraintName, "connection_id"):
		return ErrNoConnection
	// A null character, which text and jsonb can't hold.
	case pgErr.Code == "22021" || pgErr.Code == "22P05":
		return ErrUnstorable
	}
	return err
}

func notNil[T any](list []T) []T {
	if list == nil {
		return []T{}
	}
	return list
}
