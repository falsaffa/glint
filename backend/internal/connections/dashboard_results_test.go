package connections_test

import (
	"context"
	"fmt"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/audit/audittest"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/connections"
)

// dice is a chart whose query has another answer each time it's run.
const dice = `SELECT random()::text AS roll, pg_sleep(0.3)::text`

func newKeeping(t *testing.T) (*fixture, string) {
	t.Helper()
	f := newFixture(t)
	f.Kept = connections.NewKept(1_000_000)
	id := f.create(t)
	f.settle(t, id)
	return f, id
}

func person(t *testing.T, i int) context.Context {
	return auth.WithUser(t.Context(), auth.User{ID: fmt.Sprintf("00000000-0000-0000-0000-00000000000%d", i), Name: fmt.Sprint("Person ", i), Role: auth.RoleAdmin})
}

func TestPeopleOpeningADashboardTogetherAskTheDatabaseOnce(t *testing.T) {
	f, id := newKeeping(t)
	if _, err := f.glint.Exec(t.Context(), `UPDATE settings SET audit_queries = true`); err != nil {
		t.Fatal(err)
	}
	keep := connections.Keep{For: "chart", Time: time.Hour}
	open := func(ctx context.Context, keep connections.Keep) (string, time.Time) {
		result, ranAt, queryErr, err := f.RunKept(ctx, id, dice, nil, keep)
		if err != nil || queryErr != nil || len(result.Rows) != 1 {
			t.Errorf("got %v, %v, %v", result, queryErr, err)
			return "", ranAt
		}
		return result.Rows[0].Values[0].GetText(), ranAt
	}
	var (
		together sync.WaitGroup
		rolls    [10]string
	)
	for i := range rolls {
		together.Go(func() { rolls[i], _ = open(person(t, i), keep) })
	}
	together.Wait()
	first, before := open(person(t, 1), keep)
	if first == "" || time.Since(before) > time.Minute {
		t.Errorf("got %q, from %s", first, before)
	}
	for i, roll := range rolls {
		if roll != first {
			t.Errorf("person %d got %s, and a moment later it was %s", i, roll, first)
		}
	}
	// Elsewhere, the same SQL always asks the database.
	if result, _, err := f.Run(person(t, 1), id, dice, nil); err != nil || result.Rows[0].Values[0].GetText() == first {
		t.Errorf("not on a dashboard: got %v, %v", result, err)
	}
	keep.Refresh = true
	if roll, ranAt := open(person(t, 1), keep); roll == first || !ranAt.After(before) {
		t.Errorf("refreshing: got %s again", roll)
	}

	// Everyone is in the audit log, which says who got what was kept.
	audittest.Flush(t, f.log)
	rows, err := f.glint.Query(t.Context(), `
		SELECT concat_ws(' ', q.outcome, q.rows, CASE WHEN q.kept_from IS NULL THEN 'asked' ELSE 'kept' END, count(*))
		FROM audit_queries q GROUP BY q.outcome, q.rows, q.kept_from IS NULL ORDER BY 1`)
	if err != nil {
		t.Fatal(err)
	}
	got, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil || !slices.Equal(got, []string{"worked 1 asked 3", "worked 1 kept 10"}) {
		t.Errorf("the audit log has %q, %v", got, err)
	}
}

func TestSavingAConnectionStartsAfresh(t *testing.T) {
	f, id := newKeeping(t)
	run := func() string {
		t.Helper()
		result, _, _, err := f.RunKept(admin(t), id, dice, nil, connections.Keep{For: "chart", Time: time.Hour})
		if err != nil {
			t.Fatal(err)
		}
		return result.Rows[0].Values[0].GetText()
	}
	first := run()
	// A sync changes nothing about where the data is.
	f.sync(t, id)
	if got := run(); got != first {
		t.Errorf("after a sync: got %s, not %s", got, first)
	}
	f.update(t, id)
	if got := run(); got == first {
		t.Errorf("after saving: got %s again", got)
	}
}

func TestErrorsAreExplainedToEveryone(t *testing.T) {
	f, id := newKeeping(t)
	for range 2 {
		_, _, queryErr, err := f.RunKept(admin(t), id, `SELECT nope`, nil, connections.Keep{For: "chart", Time: time.Hour})
		if err != nil || queryErr == nil || queryErr.Message != `column "nope" does not exist` || queryErr.Position != 8 {
			t.Errorf("got %v, %v", queryErr, err)
		}
	}
	if _, _, queryErr, err := f.RunKept(admin(t), id, dice, []*glintv1.FilterValue{{Name: "Region", Targets: []string{"nothing"}}}, connections.Keep{For: "chart", Time: time.Hour}); err != nil || queryErr == nil {
		t.Errorf("a filter that isn't there: got %v, %v", queryErr, err)
	}
}

func TestLeavingADashboardCancelsItsQueries(t *testing.T) {
	f, id := newKeeping(t)
	ctx, leave := context.WithCancel(admin(t))
	done := make(chan error, 1)
	go func() {
		_, _, _, err := f.RunKept(ctx, id, `SELECT pg_sleep(1.9)`, nil, connections.Keep{For: "chart", Time: time.Hour})
		done <- err
	}()
	for f.running(t) == 0 {
		time.Sleep(10 * time.Millisecond)
	}
	leave()
	if err := <-done; err == nil {
		t.Error("it finished")
	}
	f.expectIdle(t)
}
