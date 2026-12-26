// Package auditlog shows admins the audit log in Settings › Audit log, keeps
// its options, and deletes entries that are too old. Package audit writes the
// entries. See docs/specs/20261225123243-audit-log.md.
package auditlog

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/access"
	"github.com/falsaffa/glint/backend/internal/audit"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/notify"
)

// ErrNotFound means there's no such entry, or it's too old to show.
var ErrNotFound = errors.New("no such entry")

const (
	// PageSize is how many entries a page has.
	PageSize = 50
	// MinDays is the least that entries are kept for. With fewer, someone with
	// a stolen admin account could erase what they did by changing one number.
	MinDays = 7
	MaxDays = 3650
)

// Settings is what the log keeps, and for how long.
type Settings struct {
	Enabled bool
	Queries bool
	Days    int
}

// Store reads the log from the Glint database.
type Store struct {
	pool *pgxpool.Pool
	log  *audit.Writer
}

// NewStore reads the log from pool, once log has saved what it's holding.
func NewStore(pool *pgxpool.Pool, log *audit.Writer) *Store {
	return &Store{pool: pool, log: log}
}

// catchUp saves the openings and queries that are waiting to be, so the log is
// up to date. It doesn't wait long, since the log can be read without them.
func (s *Store) catchUp(ctx context.Context) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	if err := s.log.Flush(ctx); err != nil {
		slog.Warn("the audit log is missing the latest openings and queries, which aren't saved yet", "error", err)
	}
}

// Query is what an entry says about a query.
type Query struct {
	Outcome   string
	ErrorCode string
	Rows      *int32
	Duration  *int64
	// KeptFrom is when the database was asked, if not for this query.
	KeptFrom *time.Time
	For      audit.Target
	// Only Event has these.
	SQL     string
	Filters []json.RawMessage
}

// Event is an entry.
type Event struct {
	ID     int64
	At     time.Time
	Kind   string
	Action string
	audit.Origin
	Target  audit.Target
	Detail  string
	Changes []audit.Change
	Query   *Query
}

const eventColumns = `e.id, e.created_at, e.kind, e.action, e.actor_kind, e.actor_id, e.actor_name, e.actor_email, e.app,
	e.target_kind, e.target_id, e.target_name, e.detail, e.changes, e.ip, e.browser,
	q.outcome, q.error_code, q.rows, q.duration_ms, q.kept_from, q.for_kind, q.for_id, q.for_name`

const eventFrom = ` FROM audit_events e
	LEFT JOIN audit_queries q ON q.event_id = e.id
	LEFT JOIN audit_sql s ON s.hash = q.sql_hash`

// fresh is true for an entry that isn't too old, even if it's still there.
const fresh = `e.created_at > now() - make_interval(days => (SELECT audit_days FROM settings))`

func scanEvent(row pgx.Row, more ...any) (Event, error) {
	var (
		e                                           Event
		q                                           Query
		outcome, errorCode, forKind, forID, forName *string
	)
	err := row.Scan(append([]any{
		&e.ID, &e.At, &e.Kind, &e.Action, &e.Actor.Kind, &e.Actor.ID, &e.Actor.Name, &e.Actor.Email, &e.App,
		&e.Target.Kind, &e.Target.ID, &e.Target.Name, &e.Detail, &e.Changes, &e.IP, &e.Browser,
		&outcome, &errorCode, &q.Rows, &q.Duration, &q.KeptFrom, &forKind, &forID, &forName}, more...)...)
	if errors.Is(err, pgx.ErrNoRows) {
		return Event{}, ErrNotFound
	}
	if err == nil && outcome != nil {
		q.Outcome, q.ErrorCode = *outcome, *errorCode
		q.For = audit.Target{Kind: audit.TargetKind(*forKind), ID: *forID, Name: *forName}
		e.Query = &q
	}
	return e, err
}

// Filter is which entries to list. Its empty values are no limit.
type Filter struct {
	Before int64
	UserID string
	// About also lists what others did to the user.
	About    bool
	Kind     string
	From, To *time.Time
	Search   string
}

// List returns a page of entries, newest first, and whether there are more.
func (s *Store) List(ctx context.Context, f Filter) (list []Event, more bool, err error) {
	s.catchUp(ctx)
	where, args := []string{fresh}, []any{}
	add := func(condition string, value any) {
		args = append(args, value)
		where = append(where, strings.ReplaceAll(condition, "?", "$"+strconv.Itoa(len(args))))
	}
	if f.Before > 0 {
		// By time, since openings and queries are saved a moment after they happen.
		add(`(e.created_at, e.id) < ((SELECT created_at FROM audit_events WHERE id = ?), ?)`, f.Before)
	}
	switch {
	case f.UserID != "" && f.About:
		add(`(e.actor_id = ? OR e.about && ARRAY[?, '`+access.AboutEveryone+`'])`, f.UserID)
	case f.UserID != "":
		add(`e.actor_id = ?`, f.UserID)
	}
	if f.Kind != "" {
		add(`e.kind = ?`, f.Kind)
	}
	if f.From != nil {
		add(`e.created_at >= ?`, *f.From)
	}
	if f.To != nil {
		add(`e.created_at < ?`, *f.To)
	}
	if search := strings.TrimSpace(f.Search); search != "" {
		add(`(e.actor_name ILIKE ? OR e.actor_email ILIKE ? OR e.app ILIKE ? OR e.target_name ILIKE ? OR e.detail ILIKE ?
			OR e.ip ILIKE ? OR q.for_name ILIKE ? OR s.sql ILIKE ? OR EXISTS (
				SELECT FROM jsonb_array_elements(e.changes) c
				WHERE c->>'what' ILIKE ? OR c->>'before' ILIKE ? OR c->>'after' ILIKE ?))`,
			"%"+strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(search)+"%")
	}
	rows, err := s.pool.Query(ctx, `SELECT `+eventColumns+eventFrom+` WHERE `+strings.Join(where, " AND ")+
		fmt.Sprintf(` ORDER BY e.created_at DESC, e.id DESC LIMIT %d`, PageSize+1), args...)
	if err != nil {
		return nil, false, err
	}
	list, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (Event, error) { return scanEvent(row) })
	if err != nil {
		return nil, false, err
	}
	if len(list) > PageSize {
		return list[:PageSize], true, nil
	}
	return list, false, nil
}

// Event returns one entry, with a query's SQL and filter values.
func (s *Store) Event(ctx context.Context, id int64) (Event, error) {
	var (
		sql     *string
		filters []json.RawMessage
	)
	e, err := scanEvent(s.pool.QueryRow(ctx, `SELECT `+eventColumns+`, s.sql, q.filters`+eventFrom+` WHERE e.id = $1 AND `+fresh, id), &sql, &filters)
	if err == nil && e.Query != nil {
		e.Query.SQL, e.Query.Filters = *sql, filters
	}
	return e, err
}

// existing finds things that are open to every admin while they exist.
var existing = map[audit.TargetKind]string{
	audit.User: "users", audit.Group: "groups", audit.Connection: "connections",
	audit.Context: "context_entries",
}

// CanOpen says whether what an entry is about still exists, and the signed-in
// admin can open it.
func (s *Store) CanOpen(ctx context.Context, t audit.Target) (bool, error) {
	if t.ID == "" {
		return false, nil
	}
	user := auth.CurrentUser(ctx)
	switch t.Kind {
	case audit.Chart, audit.Dashboard, audit.Document:
		err := access.CanOpen(ctx, s.pool, user, access.Kind(t.Kind), t.ID)
		if errors.Is(err, access.ErrNotFound) {
			return false, nil
		}
		return err == nil, err
	case audit.Folder:
		level, err := access.Folder(ctx, s.pool, user, t.ID)
		return level > access.None, err
	}
	table, ok := existing[t.Kind]
	if !ok {
		return false, nil
	}
	var found bool
	err := s.pool.QueryRow(ctx, `SELECT EXISTS (SELECT FROM `+table+` WHERE id::text = $1)`, t.ID).Scan(&found)
	return found, err
}

const readSettings = `SELECT audit_enabled, audit_queries, audit_days FROM settings`

func (s *Store) Settings(ctx context.Context) (Settings, error) {
	var out Settings
	err := s.pool.QueryRow(ctx, readSettings).Scan(&out.Enabled, &out.Queries, &out.Days)
	return out, err
}

// CountOld counts the entries older than some days.
func (s *Store) CountOld(ctx context.Context, days int) (int64, error) {
	var n int64
	err := s.pool.QueryRow(ctx, `SELECT count(*) FROM audit_events WHERE created_at <= now() - make_interval(days => $1)`, days).Scan(&n)
	return n, err
}

func onOff(on bool) string {
	if on {
		return "On"
	}
	return "Off"
}

func inDays(n int) string { return strconv.Itoa(n) + " days" }

// SetSettings changes the options, and tells the other admins if less is
// recorded or kept than before, or queries are. Turning the log off is its
// last entry, and turning it on its first.
func (s *Store) SetSettings(ctx context.Context, by notify.Actor, next Settings) error {
	// What happened before this follows the options as they were.
	s.catchUp(ctx)
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		var was Settings
		if err := tx.QueryRow(ctx, readSettings+` FOR UPDATE`).Scan(&was.Enabled, &was.Queries, &was.Days); err != nil {
			return err
		}
		if was == next {
			return nil
		}
		save := func() error {
			_, err := tx.Exec(ctx, `UPDATE settings SET audit_enabled = $1, audit_queries = $2, audit_days = $3`, next.Enabled, next.Queries, next.Days)
			return err
		}
		e := audit.Event{
			Action: glintv1.AuditAction_AUDIT_ACTION_AUDIT_CHANGED,
			Target: audit.Target{Kind: audit.Settings, Name: "Audit log"},
			Changes: audit.Changed(
				audit.Change{What: "Record every query", Before: onOff(was.Queries), After: onOff(next.Queries)},
				audit.Change{What: "Keep entries for", Before: inDays(was.Days), After: inDays(next.Days)},
			),
		}
		switch {
		case was.Enabled && !next.Enabled:
			e.Action = glintv1.AuditAction_AUDIT_ACTION_AUDIT_TURNED_OFF
			if err := audit.Record(ctx, tx, e); err != nil {
				return err
			}
			if err := save(); err != nil {
				return err
			}
		default:
			if !was.Enabled && next.Enabled {
				e.Action = glintv1.AuditAction_AUDIT_ACTION_AUDIT_TURNED_ON
			}
			if err := save(); err != nil {
				return err
			}
			if err := audit.Record(ctx, tx, e); err != nil {
				return err
			}
		}
		for _, n := range notices(by.Name, was, next) {
			n.Target = notify.Target{Kind: notify.AuditLog}
			if err := notify.Admins(ctx, tx, by, n); err != nil {
				return err
			}
		}
		return nil
	})
}

// notices are what other admins should know at once: someone with a stolen
// admin account would want to do these quietly.
func notices(by string, was, next Settings) []notify.Event {
	var out []notify.Event
	if was.Enabled && !next.Enabled {
		out = append(out, notify.Event{Title: by + " turned off the audit log", Detail: "Nothing people do in Glint is recorded until it's on again"})
	}
	recorded, records := was.Enabled && was.Queries, next.Enabled && next.Queries
	switch {
	case !recorded && records:
		out = append(out, notify.Event{Title: by + " turned on recording every query", Detail: "The audit log keeps the SQL that everyone runs"})
	case recorded && !records && next.Enabled:
		out = append(out, notify.Event{Title: by + " turned off recording every query"})
	}
	if next.Days < was.Days {
		out = append(out, notify.Event{
			Title: fmt.Sprintf("%s made the audit log keep only %d days", by, next.Days), Detail: "It kept " + strconv.Itoa(was.Days),
		})
	}
	return out
}

// Clean deletes the entries that are too old, then any SQL that no entry has.
func (s *Store) Clean(ctx context.Context) (deleted int64, err error) {
	tag, err := s.pool.Exec(ctx, `DELETE FROM audit_events e WHERE NOT (`+fresh+`)`)
	if err != nil {
		return 0, fmt.Errorf("delete old audit entries: %w", err)
	}
	const unused = `NOT EXISTS (SELECT FROM audit_queries q WHERE q.sql_hash = s.hash)`
	var any bool
	if err := s.pool.QueryRow(ctx, `SELECT EXISTS (SELECT FROM audit_sql s WHERE `+unused+`)`).Scan(&any); err != nil || !any {
		return tag.RowsAffected(), err
	}
	err = pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		// Queries being recorded wait, so none is left pointing at SQL that this
		// deletes. It takes a moment, and only while there's something to delete.
		if _, err := tx.Exec(ctx, `LOCK TABLE audit_sql IN SHARE ROW EXCLUSIVE MODE`); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `DELETE FROM audit_sql s WHERE `+unused)
		return err
	})
	if err != nil {
		return 0, fmt.Errorf("delete unused SQL: %w", err)
	}
	return tag.RowsAffected(), nil
}

// KeepClean deletes old entries now and every hour, until ctx ends.
func (s *Store) KeepClean(ctx context.Context) {
	tick := time.NewTicker(time.Hour)
	defer tick.Stop()
	for {
		if n, err := s.Clean(ctx); err != nil && ctx.Err() == nil {
			slog.Error("couldn't delete old audit entries", "error", err)
		} else if n > 0 {
			slog.Info("deleted old audit entries", "count", n)
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}
