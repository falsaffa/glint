package auditlog_test

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"connectrpc.com/connect"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"google.golang.org/protobuf/types/known/timestamppb"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/audit"
	"github.com/falsaffa/glint/backend/internal/audit/audittest"
	"github.com/falsaffa/glint/backend/internal/auditlog"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/database"
	"github.com/falsaffa/glint/backend/internal/testdb"
	"github.com/falsaffa/glint/backend/migrations"
)

type fixture struct {
	*auditlog.Service
	pool *pgxpool.Pool
	auth *auth.Store
	log  *audit.Writer
	// ada and bob are Admins, and ben is an Editor.
	ada, bob, ben context.Context
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	pool, err := database.Open(t.Context(), testdb.New(t), "")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if _, err := database.Migrate(t.Context(), pool, migrations.FS); err != nil {
		t.Fatal(err)
	}
	log := audittest.Writer(t, pool)
	f := &fixture{Service: &auditlog.Service{Store: auditlog.NewStore(pool, log)}, pool: pool, auth: auth.NewStore(pool), log: log}
	f.ada, f.bob, f.ben = f.add(t, "Ada", auth.RoleAdmin), f.add(t, "Bob", auth.RoleAdmin), f.add(t, "Ben", auth.RoleEditor)
	return f
}

func (f *fixture) add(t *testing.T, name string, role auth.Role) context.Context {
	t.Helper()
	email := strings.ToLower(name) + "@example.com"
	id, err := f.auth.AddUser(t.Context(), auth.Identity{Issuer: "test", Subject: name, Email: email, Name: name}, role)
	if err != nil {
		t.Fatal(err)
	}
	return auth.WithUser(t.Context(), auth.User{ID: id, Name: name, Email: email, Role: role})
}

func (f *fixture) record(t *testing.T, ctx context.Context, e audit.Event) {
	t.Helper()
	if err := pgx.BeginFunc(ctx, f.pool, func(tx pgx.Tx) error { return audit.Record(ctx, tx, e) }); err != nil {
		t.Fatal(err)
	}
}

func (f *fixture) query(t *testing.T, ctx context.Context, sql string) {
	t.Helper()
	f.log.Start(ctx, audit.Query{
		Action: glintv1.AuditAction_AUDIT_ACTION_QUERY_RUN, Connection: audit.Target{Kind: audit.Connection, ID: "c", Name: "Shop"}, SQL: sql,
		Filters: []*glintv1.FilterValue{{Name: "Region", Targets: []string{"x"}, Value: &glintv1.FilterValue_Text{Text: &glintv1.TextValues{Values: []string{"North"}}}}},
	}).End(audit.Worked, "", 3)
	audittest.Flush(t, f.log)
}

func (f *fixture) exec(t *testing.T, sql string, args ...any) {
	t.Helper()
	if _, err := f.pool.Exec(t.Context(), sql, args...); err != nil {
		t.Fatal(err)
	}
}

func (f *fixture) list(t *testing.T, in *glintv1.ListAuditEventsRequest) (*glintv1.ListAuditEventsResponse, []string) {
	t.Helper()
	res, err := f.ListAuditEvents(f.ada, connect.NewRequest(in))
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, e := range res.Msg.Events {
		names = append(names, e.Actor.Name+" "+e.Target.Name)
	}
	return res.Msg, names
}

func (f *fixture) set(t *testing.T, ctx context.Context, on, queries bool, days int32) {
	t.Helper()
	if _, err := f.UpdateAuditSettings(ctx, connect.NewRequest(&glintv1.UpdateAuditSettingsRequest{
		Settings: &glintv1.AuditSettings{Enabled: on, RecordQueries: queries, KeepDays: days},
	})); err != nil {
		t.Fatal(err)
	}
}

func opened(name string) audit.Event {
	return audit.Event{Action: glintv1.AuditAction_AUDIT_ACTION_CONTENT_OPENED, Target: audit.Target{Kind: audit.Dashboard, ID: name, Name: name}}
}

func shared(name string, about ...string) audit.Event {
	return audit.Event{
		Action: glintv1.AuditAction_AUDIT_ACTION_CONTENT_SHARED, Target: audit.Target{Kind: audit.Dashboard, ID: name, Name: name}, About: about,
		Changes: []audit.Change{{What: "Ben", After: "Viewer"}},
	}
}

func TestFindingEntries(t *testing.T) {
	f := newFixture(t)
	f.exec(t, `UPDATE settings SET audit_queries = true`)
	ben := auth.CurrentUser(f.ben)
	f.record(t, f.ada, shared("Payroll", ben.ID))
	f.record(t, f.ada, shared("News", "everyone"))
	f.record(t, f.ada, shared("Secret"))
	f.record(t, f.ben, opened("Payroll"))
	f.query(t, f.ben, "SELECT 100% FROM salaries_2026")
	f.exec(t, `UPDATE audit_events SET created_at = now() - interval '2 days' WHERE target_name = 'Secret'`)

	for name, test := range map[string]struct {
		in   *glintv1.ListAuditEventsRequest
		want []string
	}{
		"everything":        {&glintv1.ListAuditEventsRequest{}, []string{"Ben Shop", "Ben Payroll", "Ada News", "Ada Payroll", "Ada Secret"}},
		"what Ben did":      {&glintv1.ListAuditEventsRequest{UserId: ben.ID}, []string{"Ben Shop", "Ben Payroll"}},
		"and to him":        {&glintv1.ListAuditEventsRequest{UserId: ben.ID, IncludeAbout: true}, []string{"Ben Shop", "Ben Payroll", "Ada News", "Ada Payroll"}},
		"sharing":           {&glintv1.ListAuditEventsRequest{Kind: glintv1.AuditKind_AUDIT_KIND_SHARING}, []string{"Ada News", "Ada Payroll", "Ada Secret"}},
		"dates":             {&glintv1.ListAuditEventsRequest{To: timestamppb.New(time.Now().Add(-24 * time.Hour))}, []string{"Ada Secret"}},
		"since":             {&glintv1.ListAuditEventsRequest{From: timestamppb.New(time.Now().Add(-time.Hour)), Kind: glintv1.AuditKind_AUDIT_KIND_SHARING}, []string{"Ada News", "Ada Payroll"}},
		"a name":            {&glintv1.ListAuditEventsRequest{Search: "payROLL"}, []string{"Ben Payroll", "Ada Payroll"}},
		"SQL":               {&glintv1.ListAuditEventsRequest{Search: "from salaries_"}, []string{"Ben Shop"}},
		"text, not a match": {&glintv1.ListAuditEventsRequest{Search: "100%  FROM"}, nil},
		"a change":          {&glintv1.ListAuditEventsRequest{Search: "viewer"}, []string{"Ada News", "Ada Payroll", "Ada Secret"}},
	} {
		if res, got := f.list(t, test.in); !slices.Equal(got, test.want) || res.More {
			t.Errorf("%s: got %q, want %q", name, got, test.want)
		}
	}

	// The list leaves out SQL and filter values, which opening an entry shows.
	res, _ := f.list(t, &glintv1.ListAuditEventsRequest{})
	if q := res.Events[0].Query; q.Query != "" || q.Filters != nil || q.GetRows() != 3 || q.Outcome != glintv1.AuditOutcome_AUDIT_OUTCOME_WORKED {
		t.Errorf("got %v", q)
	}
	one, err := f.GetAuditEvent(f.ada, connect.NewRequest(&glintv1.GetAuditEventRequest{Id: res.Events[0].Id}))
	if err != nil {
		t.Fatal(err)
	}
	if q := one.Msg.Event.Query; q.Query != "SELECT 100% FROM salaries_2026" || len(q.Filters) != 1 || q.Filters[0].GetText().Values[0] != "North" {
		t.Errorf("got %v", q)
	}
}

func TestPages(t *testing.T) {
	f := newFixture(t)
	for i := range auditlog.PageSize + 5 {
		f.record(t, f.ben, opened(fmt.Sprint(i)))
	}
	// Some at the very same time, across the end of the page.
	f.exec(t, `UPDATE audit_events SET created_at = (SELECT created_at FROM audit_events WHERE target_name = '3') WHERE target_name::int BETWEEN 3 AND 6`)
	first, _ := f.list(t, &glintv1.ListAuditEventsRequest{})
	if len(first.Events) != auditlog.PageSize || !first.More {
		t.Fatalf("got %d, more %v", len(first.Events), first.More)
	}
	next, names := f.list(t, &glintv1.ListAuditEventsRequest{Before: first.Events[auditlog.PageSize-1].Id})
	if len(names) != 5 || names[0] != "Ben 4" || next.More {
		t.Errorf("got %q, more %v", names, next.More)
	}
}

// Queries are saved after they run, so changes made since can be in the
// database first. They're still listed when they happened.
func TestEntriesAreInTheOrderTheyHappened(t *testing.T) {
	f := newFixture(t)
	f.exec(t, `UPDATE settings SET audit_queries = true`)
	f.log.Opened(f.ben, audit.Target{Kind: audit.Dashboard, ID: "d", Name: "Sales"}, "")
	running := f.log.Start(f.ben, audit.Query{Action: glintv1.AuditAction_AUDIT_ACTION_QUERY_RUN, Connection: audit.Target{Kind: audit.Connection, ID: "c", Name: "Shop"}, SQL: "SELECT 1"})
	time.Sleep(10 * time.Millisecond)
	f.record(t, f.ada, shared("Payroll"))
	running.End(audit.Worked, "", 1)
	if _, got := f.list(t, &glintv1.ListAuditEventsRequest{}); !slices.Equal(got, []string{"Ada Payroll", "Ben Shop", "Ben Sales"}) {
		t.Errorf("got %q", got)
	}
}

// What happened before the options changed follows the options as they were.
func TestChangingOptionsWaitsForWhatHappenedBefore(t *testing.T) {
	f := newFixture(t)
	run := func(name string) {
		f.log.Start(f.ben, audit.Query{
			Action: glintv1.AuditAction_AUDIT_ACTION_QUERY_RUN, Connection: audit.Target{Kind: audit.Connection, ID: name, Name: name}, SQL: "SELECT 1",
		}).End(audit.Worked, "", 1)
	}
	run("Before")
	f.set(t, f.ada, true, true, 30)
	run("While on")
	f.set(t, f.ada, false, true, 30)
	run("After")
	f.log.Opened(f.ben, audit.Target{Kind: audit.Dashboard, ID: "d", Name: "After"}, "")
	if _, got := f.list(t, &glintv1.ListAuditEventsRequest{}); !slices.Equal(got, []string{"Ada Audit log", "Ben While on", "Ada Audit log"}) {
		t.Errorf("got %q", got)
	}
}

func TestOnlyAdminsUseTheAuditLog(t *testing.T) {
	f := newFixture(t)
	for _, err := range []error{
		second(f.ListAuditEvents(f.ben, connect.NewRequest(&glintv1.ListAuditEventsRequest{}))),
		second(f.GetAuditEvent(f.ben, connect.NewRequest(&glintv1.GetAuditEventRequest{Id: "1"}))),
		second(f.GetAuditSettings(f.ben, connect.NewRequest(&glintv1.GetAuditSettingsRequest{}))),
		second(f.UpdateAuditSettings(f.ben, connect.NewRequest(&glintv1.UpdateAuditSettingsRequest{Settings: &glintv1.AuditSettings{KeepDays: 30}}))),
		second(f.CountOldAuditEvents(f.ben, connect.NewRequest(&glintv1.CountOldAuditEventsRequest{KeepDays: 7}))),
	} {
		if connect.CodeOf(err) != connect.CodePermissionDenied {
			t.Errorf("got %v", err)
		}
	}
}

func second[T any](_ T, err error) error { return err }

func TestOldEntriesAreDeleted(t *testing.T) {
	f := newFixture(t)
	f.exec(t, `UPDATE settings SET audit_queries = true`)
	f.query(t, f.ben, "SELECT old")
	f.query(t, f.ben, "SELECT both")
	f.exec(t, `UPDATE audit_events SET created_at = now() - interval '10 days'`)
	f.query(t, f.ben, "SELECT both")
	old, _ := f.list(t, &glintv1.ListAuditEventsRequest{})

	// Too few or too many days are refused, and 7 deletes two entries.
	for _, days := range []int32{0, 6, 3651} {
		if _, err := f.UpdateAuditSettings(f.ada, connect.NewRequest(&glintv1.UpdateAuditSettingsRequest{Settings: &glintv1.AuditSettings{Enabled: true, KeepDays: days}})); connect.CodeOf(err) != connect.CodeInvalidArgument {
			t.Errorf("%d days: got %v", days, err)
		}
	}
	count, err := f.CountOldAuditEvents(f.ada, connect.NewRequest(&glintv1.CountOldAuditEventsRequest{KeepDays: 7}))
	if err != nil || count.Msg.Count != 2 {
		t.Fatalf("got %v, %v", count, err)
	}
	// They don't show even before they're deleted.
	f.exec(t, `UPDATE settings SET audit_days = 7`)
	if _, names := f.list(t, &glintv1.ListAuditEventsRequest{}); len(names) != 1 {
		t.Errorf("got %q", names)
	}
	if _, err := f.GetAuditEvent(f.ada, connect.NewRequest(&glintv1.GetAuditEventRequest{Id: old.Events[2].Id})); connect.CodeOf(err) != connect.CodeNotFound {
		t.Errorf("got %v", err)
	}
	if n, err := f.Store.Clean(t.Context()); err != nil || n != 2 {
		t.Fatalf("deleted %d, %v", n, err)
	}
	var sql []string
	if err := f.pool.QueryRow(t.Context(), `SELECT array_agg(sql) FROM audit_sql`).Scan(&sql); err != nil || !slices.Equal(sql, []string{"SELECT both"}) {
		t.Errorf("kept %q, %v", sql, err)
	}
}

// Queries recorded while old ones are deleted never lose their SQL.
func TestCleaningWhileRecording(t *testing.T) {
	f := newFixture(t)
	f.exec(t, `UPDATE settings SET audit_queries = true`)
	var wg sync.WaitGroup
	for range 4 {
		wg.Go(func() {
			for range 25 {
				f.log.Start(f.ben, audit.Query{Action: glintv1.AuditAction_AUDIT_ACTION_QUERY_RUN, SQL: "SELECT 1"})
				if err := f.log.Flush(t.Context()); err != nil {
					t.Error(err)
				}
				// One row at a time: statements that each lock many rows can
				// deadlock, with one another and with Clean.
				rows, _ := f.pool.Query(t.Context(), `SELECT id FROM audit_events WHERE created_at > now() - interval '1 day'`)
				ids, err := pgx.CollectRows(rows, pgx.RowTo[int64])
				if err != nil {
					t.Error(err)
				}
				for _, id := range ids {
					if _, err := f.pool.Exec(t.Context(), `UPDATE audit_events SET created_at = now() - interval '1 year' WHERE id = $1`, id); err != nil {
						t.Error(err)
					}
				}
			}
		})
	}
	wg.Go(func() {
		for range 40 {
			if _, err := f.Store.Clean(t.Context()); err != nil {
				t.Error(err)
			}
		}
	})
	wg.Wait()
	f.exec(t, `UPDATE audit_events SET created_at = now()`)
	f.log.Start(f.ben, audit.Query{Action: glintv1.AuditAction_AUDIT_ACTION_QUERY_RUN, SQL: "SELECT 1"})
	if res, _ := f.list(t, &glintv1.ListAuditEventsRequest{}); len(res.Events) == 0 || res.Events[0].Query == nil {
		t.Errorf("got %v", res.Events)
	}
}

func TestOtherAdminsAreToldOfLessBeingKept(t *testing.T) {
	f := newFixture(t)
	f.set(t, f.ada, true, true, 60)
	f.set(t, f.ada, true, false, 7)
	f.set(t, f.ada, false, false, 7)
	f.set(t, f.ada, false, false, 7)
	f.set(t, f.ada, true, false, 30)
	rows, err := f.pool.Query(t.Context(), `SELECT u.name || ': ' || n.title FROM notifications n JOIN users u ON u.id = n.user_id WHERE n.target_kind = 'audit_log' ORDER BY n.id`)
	if err != nil {
		t.Fatal(err)
	}
	got, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{
		"Bob: Ada turned on recording every query", "Bob: Ada turned off recording every query",
		"Bob: Ada made the audit log keep only 7 days", "Bob: Ada turned off the audit log",
	}; !slices.Equal(got, want) {
		t.Errorf("got %q, want %q", got, want)
	}
}

func TestOpeningIsRecordedOnceAnHour(t *testing.T) {
	f := newFixture(t)
	open := func(ctx context.Context) { f.log.Opened(ctx, opened("Shop").Target, "") }
	// A dashboard's charts all load at once.
	var wg sync.WaitGroup
	for range 20 {
		wg.Go(func() { open(f.ben) })
	}
	wg.Wait()
	count := func(want int) {
		t.Helper()
		if _, got := f.list(t, &glintv1.ListAuditEventsRequest{}); len(got) != want {
			t.Errorf("got %q, want %d", got, want)
		}
	}
	count(1)
	// Someone else, another address, and another app are each their own.
	open(f.ada)
	from := audit.OriginOf(f.ben)
	from.IP = "203.0.113.9"
	open(audit.WithOrigin(f.ben, from))
	from.App = "Claude"
	open(audit.WithOrigin(f.ben, from))
	count(4)
	open(f.ben)
	count(4)
	f.exec(t, `UPDATE audit_events SET created_at = now() - interval '61 minutes'`)
	open(f.ben)
	open(f.ben)
	count(5)
}

func TestWhatAnAdminCanOpen(t *testing.T) {
	f := newFixture(t)
	id := auth.CurrentUser(f.ben).ID
	for want, target := range map[bool]audit.Target{
		true: {Kind: audit.User, ID: id}, false: {Kind: audit.Dashboard, ID: id},
	} {
		if ok, err := f.Store.CanOpen(f.ada, target); err != nil || ok != want {
			t.Errorf("%v: got %v, %v", target, ok, err)
		}
	}
}
