package audit

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"log/slog"
	"strings"
	"time"

	"google.golang.org/protobuf/encoding/protojson"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
)

// Outcome is how a query ended.
type Outcome string

const (
	Worked    Outcome = "worked"
	Failed    Outcome = "failed"
	Cancelled Outcome = "cancelled"
	refused   Outcome = "refused"
	started   Outcome = "started"
)

type queryForKey struct{}

type queryFor struct {
	content Target
	detail  string
}

// ForContent returns a context whose queries are for a chart or dashboard, as
// their entries then say. detail is the entry's, if the query has none of its
// own, such as which of a dashboard's charts it is.
func ForContent(ctx context.Context, t Target, detail string) context.Context {
	return context.WithValue(ctx, queryForKey{}, queryFor{t, detail})
}

// Query is a query that someone runs.
type Query struct {
	// Action is AUDIT_ACTION_QUERY_RUN, or AUDIT_ACTION_VALUES_LISTED.
	Action Action
	// Connection is the database it runs on.
	Connection Target
	SQL        string
	Filters    []*glintv1.FilterValue
	// Detail says more in a few words.
	Detail string
}

// Running is a query that hasn't ended. A nil one isn't recorded, and does
// nothing.
type Running struct {
	writer *Writer
	since  time.Time
	// waited is how much of the time since then it wasn't running.
	waited time.Duration
	// kept is when the database was asked, if it wasn't for this query.
	kept *time.Time
	// args are for insertQuery, all but how long ago it began and how it ended.
	args []any
	// id is its entry's, once that's saved. Only the Writer's own goroutine uses it.
	id int64
}

// ending is how a query ended.
type ending struct {
	outcome Outcome
	code    string
	rows    *int
	took    *int64
	kept    *time.Time
}

const insertQuery = `
	WITH text AS (
		INSERT INTO audit_sql (hash, sql) VALUES ($17::bytea, $18) ON CONFLICT DO NOTHING
	), event AS (
		INSERT INTO audit_events (` + columns + `) SELECT ` + placeholders + ` RETURNING id
	)
	INSERT INTO audit_queries (event_id, sql_hash, filters, for_kind, for_id, for_name, outcome, error_code, rows, duration_ms, kept_from)
	SELECT id, $17::bytea, $19::jsonb, $20, $21, $22, $23, $24, $25, $26, $27 FROM event
	RETURNING event_id`

// Start notes a query that's about to run. It's saved a moment later, while
// the query runs, if an admin turned that on.
func (w *Writer) Start(ctx context.Context, q Query) *Running {
	if w == nil {
		return nil
	}
	r, err := newRunning(ctx, q)
	if err != nil {
		slog.Error("couldn't record a query in the audit log", "error", err)
		return nil
	}
	r.writer = w
	if !w.add(note{start: r}) {
		return nil
	}
	return r
}

// Refuse notes a query that someone isn't allowed to run.
func (w *Writer) Refuse(ctx context.Context, q Query) {
	if r := w.Start(ctx, q); r != nil {
		w.add(note{ended: r, how: ending{outcome: refused}})
	}
}

func newRunning(ctx context.Context, q Query) (*Running, error) {
	since := time.Now()
	from, _ := ctx.Value(queryForKey{}).(queryFor)
	if q.Detail == "" {
		q.Detail = from.detail
	}
	args, err := values(ctx, Event{Action: q.Action, Target: q.Connection, Detail: q.Detail})
	if err != nil {
		return nil, err
	}
	filters := make([]json.RawMessage, 0, len(q.Filters))
	for _, f := range q.Filters {
		data, err := protojson.Marshal(f)
		if err != nil {
			return nil, err
		}
		filters = append(filters, data)
	}
	written, err := json.Marshal(filters)
	if err != nil {
		return nil, err
	}
	// Postgres stores no null characters, in text or JSON. No database would
	// run SQL with one either.
	sql := strings.ReplaceAll(q.SQL, "\x00", "\uFFFD")
	hash := sha256.Sum256([]byte(sql))
	return &Running{since: since, args: append(args,
		hash[:], sql, strings.ReplaceAll(string(written), `\u0000`, `\ufffd`),
		string(from.content.Kind), from.content.ID, from.content.Name,
	)}, nil
}

// Waited says how long the query waited before it ran, which isn't part of its
// duration.
func (r *Running) Waited(d time.Duration) {
	if r != nil {
		r.waited = d
	}
}

// KeptFrom says that the query didn't run for this person, who got what it
// returned to someone else, and when it ran.
func (r *Running) KeptFrom(at time.Time) {
	if r != nil && !at.IsZero() {
		r.kept = &at
	}
}

// End notes how the query ended. code is the database's own for an error,
// whose message is never kept, since it can quote the data.
func (r *Running) End(outcome Outcome, code string, rows int) {
	if r == nil {
		return
	}
	took := (time.Since(r.since) - r.waited).Milliseconds()
	how := ending{outcome: outcome, code: code, took: &took, kept: r.kept}
	if outcome == Worked {
		how.rows = &rows
	}
	r.writer.add(note{ended: r, how: how})
}
