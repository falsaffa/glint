package audit

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"google.golang.org/protobuf/encoding/protojson"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
)

// Outcome is how a query ended.
type Outcome string

const (
	Worked    Outcome = "worked"
	Failed    Outcome = "failed"
	Cancelled Outcome = "cancelled"
	Refused   Outcome = "refused"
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

// Pool runs one statement at a time.
type Pool interface {
	Execer
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// Running is a query that was recorded and hasn't ended. A nil one wasn't
// recorded, and does nothing.
type Running struct {
	pool  Pool
	id    int64
	since time.Time
}

// StartQuery records a query before it runs, if an admin turned that on. If it
// fails, the query mustn't run.
func StartQuery(ctx context.Context, pool Pool, q Query) (*Running, error) {
	return record(ctx, pool, q, started)
}

// RefuseQuery records a query that someone isn't allowed to run.
func RefuseQuery(ctx context.Context, pool Pool, q Query) error {
	_, err := record(ctx, pool, q, Refused)
	return err
}

func record(ctx context.Context, pool Pool, q Query, outcome Outcome) (*Running, error) {
	from, _ := ctx.Value(queryForKey{}).(queryFor)
	content := from.content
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
	written = []byte(strings.ReplaceAll(string(written), `\u0000`, `\ufffd`))
	hash := sha256.Sum256([]byte(sql))
	var id int64
	// One statement, so it's one trip to the database, and all or nothing.
	err = pool.QueryRow(ctx, `
		WITH wanted AS (
			SELECT FROM settings WHERE audit_enabled AND audit_queries
		), text AS (
			INSERT INTO audit_sql (hash, sql) SELECT $16::bytea, $17 FROM wanted ON CONFLICT DO NOTHING
		), event AS (
			INSERT INTO audit_events (`+columns+`) SELECT `+placeholders+` FROM wanted RETURNING id
		)
		INSERT INTO audit_queries (event_id, sql_hash, filters, for_kind, for_id, for_name, outcome)
		SELECT id, $16::bytea, $18::jsonb, $19, $20, $21, $22 FROM event
		RETURNING event_id`,
		append(args, hash[:], sql, string(written), string(content.Kind), content.ID, content.Name, string(outcome))...).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("record a query in the audit log: %w", err)
	}
	return &Running{pool: pool, id: id, since: time.Now()}, nil
}

// End says how the query ended. code is the database's own for an error, whose
// message is never kept, since it can quote the data. The entry is there
// already, so a failure here only leaves out how it ended.
func (r *Running) End(ctx context.Context, outcome Outcome, code string, rows int) {
	if r == nil {
		return
	}
	took := time.Since(r.since)
	// The person may have cancelled the query, and its context with it.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	var count *int
	if outcome == Worked {
		count = &rows
	}
	if _, err := r.pool.Exec(ctx, `UPDATE audit_queries SET outcome = $2, error_code = $3, rows = $4, duration_ms = $5 WHERE event_id = $1`,
		r.id, string(outcome), code, count, took.Milliseconds()); err != nil {
		slog.Error("couldn't record how a query ended", "error", err)
	}
}

// RecordsQueries says whether queries are recorded, to tell people so.
func RecordsQueries(ctx context.Context, pool Pool) (on bool, err error) {
	err = pool.QueryRow(ctx, `SELECT audit_enabled AND audit_queries FROM settings`).Scan(&on)
	return on, err
}
