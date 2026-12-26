package audit_test

import (
	"context"
	"slices"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/audit"
	"github.com/falsaffa/glint/backend/internal/audit/audittest"
	"github.com/falsaffa/glint/backend/internal/database"
	"github.com/falsaffa/glint/backend/internal/testdb"
	"github.com/falsaffa/glint/backend/migrations"
)

func newDatabase(t *testing.T) *pgxpool.Pool {
	t.Helper()
	pool, err := database.Open(t.Context(), testdb.New(t), "")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if _, err := database.Migrate(t.Context(), pool, migrations.FS); err != nil {
		t.Fatal(err)
	}
	exec(t, pool, `UPDATE settings SET audit_queries = true`)
	return pool
}

func exec(t *testing.T, pool *pgxpool.Pool, sql string) {
	t.Helper()
	if _, err := pool.Exec(t.Context(), sql); err != nil {
		t.Fatal(err)
	}
}

func dashboard(name string) audit.Target {
	return audit.Target{Kind: audit.Dashboard, ID: name, Name: name}
}

func query(name string) audit.Query {
	return audit.Query{
		Action: glintv1.AuditAction_AUDIT_ACTION_QUERY_RUN, Connection: audit.Target{Kind: audit.Connection, ID: name, Name: name}, SQL: "SELECT 1",
	}
}

// saved lists the entries, oldest first: what each is about, and how it ended.
func saved(t *testing.T, pool *pgxpool.Pool) []string {
	t.Helper()
	rows, err := pool.Query(t.Context(), `
		SELECT target_name || coalesce(' ' || outcome, '') || coalesce(' ' || rows, '')
		FROM audit_events e LEFT JOIN audit_queries q ON q.event_id = e.id ORDER BY created_at, e.id`)
	if err != nil {
		t.Fatal(err)
	}
	got, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	return got
}

func want(t *testing.T, pool *pgxpool.Pool, want ...string) {
	t.Helper()
	if got := saved(t, pool); !slices.Equal(got, want) {
		t.Errorf("saved %q, want %q", got, want)
	}
}

// Nobody asks for these, so they have to be saved without that.
func TestNotesAreSavedOnTheirOwn(t *testing.T) {
	pool := newDatabase(t)
	w := audittest.Writer(t, pool)
	w.Opened(t.Context(), dashboard("Sales"), "")
	w.Start(t.Context(), query("Shop")).End(audit.Worked, "", 2)
	for range 100 {
		if len(saved(t, pool)) > 0 {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	want(t, pool, "Sales", "Shop worked 2")
}

// A query that takes a while is there while it runs.
func TestAQueryIsSavedBeforeItEnds(t *testing.T) {
	pool := newDatabase(t)
	w := audittest.Writer(t, pool)
	long, short := w.Start(t.Context(), query("Long")), w.Start(t.Context(), query("Short"))
	w.Refuse(t.Context(), query("Secret"))
	short.End(audit.Failed, "42P01", 0)
	audittest.Flush(t, w)
	want(t, pool, "Long started", "Short failed", "Secret refused")
	long.End(audit.Worked, "", 5)
	audittest.Flush(t, w)
	want(t, pool, "Long worked 5", "Short failed", "Secret refused")
}

// Whoever gets a result that was already kept is recorded too, and from when it is.
func TestAKeptResultSaysFromWhen(t *testing.T) {
	pool := newDatabase(t)
	w := audittest.Writer(t, pool)
	at := time.Date(2026, 12, 24, 23, 50, 0, 0, time.UTC)
	started := w.Start(t.Context(), query("Later"))
	audittest.Flush(t, w)
	together := w.Start(t.Context(), query("Together"))
	for _, r := range []*audit.Running{started, together} {
		r.KeptFrom(at)
		r.End(audit.Worked, "", 2)
	}
	w.Start(t.Context(), query("Asked")).End(audit.Worked, "", 2)
	audittest.Flush(t, w)
	want(t, pool, "Later worked 2", "Together worked 2", "Asked worked 2")
	var kept, asked int
	err := pool.QueryRow(t.Context(), `SELECT count(*) FILTER (WHERE kept_from = $1), count(*) FILTER (WHERE kept_from IS NULL) FROM audit_queries`, at).Scan(&kept, &asked)
	if err != nil || kept != 2 || asked != 1 {
		t.Errorf("%d kept and %d asked, %v", kept, asked, err)
	}
}

func TestNotesWaitWhileTheDatabaseIsAway(t *testing.T) {
	pool := newDatabase(t)
	w := audittest.Writer(t, pool)
	exec(t, pool, `ALTER TABLE audit_events RENAME TO away`)
	w.Opened(t.Context(), dashboard("Sales"), "")
	running := w.Start(t.Context(), query("Shop"))
	short, cancel := context.WithTimeout(t.Context(), 100*time.Millisecond)
	defer cancel()
	if err := w.Flush(short); err == nil {
		t.Error("said they were saved")
	}
	running.End(audit.Worked, "", 1)
	exec(t, pool, `ALTER TABLE away RENAME TO audit_events`)
	audittest.Flush(t, w)
	want(t, pool, "Sales", "Shop worked 1")
}

// One that can never be saved doesn't keep the others out.
func TestOnlyWhatTheDatabaseRefusesIsLeftOut(t *testing.T) {
	pool := newDatabase(t)
	w := audittest.Writer(t, pool)
	exec(t, pool, `ALTER TABLE audit_events ADD CHECK (target_name <> 'Bad')`)
	good, bad := w.Start(t.Context(), query("Good")), w.Start(t.Context(), query("Bad"))
	w.Opened(t.Context(), dashboard("Sales"), "")
	bad.End(audit.Worked, "", 1)
	good.End(audit.Worked, "", 1)
	audittest.Flush(t, w)
	want(t, pool, "Good worked 1", "Sales")
}

// slower makes each transaction hear later than the one before that it began,
// as when the computer gets busier.
type slower struct{ by time.Duration }

type began struct{}

func (s *slower) TraceQueryStart(ctx context.Context, _ *pgx.Conn, q pgx.TraceQueryStartData) context.Context {
	return context.WithValue(ctx, began{}, q.SQL == "begin")
}

func (s *slower) TraceQueryEnd(ctx context.Context, _ *pgx.Conn, _ pgx.TraceQueryEndData) {
	if ctx.Value(began{}) == true {
		time.Sleep(s.by)
		s.by += 50 * time.Millisecond
	}
}

// Entries stay in order however long the database takes to answer, whether
// they're saved together, one by one after it refused another, or later.
func TestEntriesStayInOrderWhenTheDatabaseIsSlow(t *testing.T) {
	pool := newDatabase(t)
	exec(t, pool, `ALTER TABLE audit_events ADD CHECK (target_name <> 'Bad')`)
	cfg := pool.Config()
	cfg.ConnConfig.Tracer = &slower{}
	slow, err := pgxpool.NewWithConfig(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(slow.Close)
	w := audittest.Writer(t, slow)
	for _, name := range []string{"1", "Bad", "2", "3"} {
		w.Start(t.Context(), query(name)).End(audit.Worked, "", 1)
	}
	audittest.Flush(t, w)
	w.Opened(t.Context(), dashboard("4"), "")
	audittest.Flush(t, w)
	want(t, pool, "1 worked 1", "2 worked 1", "3 worked 1", "4")
}

func TestStoppingSavesWhatIsLeft(t *testing.T) {
	pool := newDatabase(t)
	w, err := audit.NewWriter(pool)
	if err != nil {
		t.Fatal(err)
	}
	w.Opened(t.Context(), dashboard("Sales"), "")
	w.Start(t.Context(), query("Shop")).End(audit.Cancelled, "", 0)
	stopped, stop := context.WithCancel(t.Context())
	stop()
	w.Run(stopped)
	want(t, pool, "Sales", "Shop cancelled")
}

// While the database is away for long, memory doesn't fill up.
func TestOnlySoManyNotesWait(t *testing.T) {
	pool := newDatabase(t)
	w, err := audit.NewWriter(pool)
	if err != nil {
		t.Fatal(err)
	}
	first := w.Start(t.Context(), query("First"))
	for range 20_000 {
		w.Opened(t.Context(), dashboard("Sales"), "")
	}
	if late := w.Start(t.Context(), query("Late")); late != nil {
		t.Error("still noted more")
	}
	// How a query ended is always noted, since there's one for each that began.
	first.End(audit.Worked, "", 1)
	stopped, stop := context.WithCancel(t.Context())
	stop()
	w.Run(stopped)
	want(t, pool, "First worked 1", "Sales")
}

func TestWithoutAWriterNothingIsRecorded(t *testing.T) {
	var w *audit.Writer
	w.Opened(t.Context(), dashboard("Sales"), "")
	w.Start(t.Context(), query("Shop")).End(audit.Worked, "", 1)
	w.Refuse(t.Context(), query("Shop"))
	if err := w.Flush(t.Context()); err != nil {
		t.Error(err)
	}
}
