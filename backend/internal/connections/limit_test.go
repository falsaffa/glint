package connections_test

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"connectrpc.com/connect"
	"github.com/jackc/pgx/v5"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/audit/audittest"
	"github.com/falsaffa/glint/backend/internal/auth"
)

func TestOnlySoManyQueriesRunAtOnce(t *testing.T) {
	f := newFixture(t)
	id := f.create(t)
	if at := f.settle(t, id).QueriesAtOnce; at != 8 {
		t.Fatalf("a new connection runs %d at once", at)
	}
	var running sync.WaitGroup
	for i := range 60 {
		person := fmt.Sprintf("00000000-0000-0000-0000-00000000000%d", i%3)
		ctx := auth.WithUser(t.Context(), auth.User{ID: person, Role: auth.RoleAdmin})
		running.Go(func() {
			// Some fail, which has to free their place too.
			sql := `SELECT pg_sleep(0.1)`
			if i%5 == 0 {
				sql = `SELECT pg_sleep(0.1), 1 / (random() * 0)::int`
			}
			res, err := f.RunQuery(ctx, connect.NewRequest(&glintv1.RunQueryRequest{ConnectionId: id, Query: sql}))
			if err != nil || (res.Msg.GetError() != nil) != (i%5 == 0) {
				t.Errorf("query %d: %v, %v", i, res, err)
			}
		})
	}
	done := make(chan struct{})
	go func() { running.Wait(); close(done) }()
	most := 0
	for ended := false; !ended; {
		most = max(most, f.running(t))
		select {
		case <-done:
			ended = true
		case <-time.After(5 * time.Millisecond):
		}
	}
	if most != 8 {
		t.Errorf("%d ran at once, want 8", most)
	}
}

// reader makes a user of the customer's database that can have only so many
// connections open, and connects as them.
func (f *fixture) reader(t *testing.T, connections int) {
	t.Helper()
	role := fmt.Sprintf("reader_%d", time.Now().UnixNano())
	f.exec(t, fmt.Sprintf(`CREATE ROLE %s LOGIN PASSWORD 'p' CONNECTION LIMIT %d`, role, connections))
	t.Cleanup(func() { f.source.Exec(context.Background(), `DROP ROLE `+role) })
	f.input.Username, f.input.Password = role, "p"
}

func TestAFullDatabaseIsTriedAgain(t *testing.T) {
	f := newFixture(t)
	f.reader(t, 1)
	id := f.create(t)
	f.settle(t, id)

	cfg := f.source.Config().Copy()
	cfg.User, cfg.Password = f.input.Username, f.input.Password
	var other *pgx.Conn
	for range 100 { // The sync's own connection may take a moment to go.
		var err error
		if other, err = pgx.ConnectConfig(t.Context(), cfg); err == nil {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if other == nil {
		t.Fatal("couldn't take the only connection")
	}
	time.AfterFunc(700*time.Millisecond, func() { other.Close(context.Background()) })
	f.glint.Exec(t.Context(), `UPDATE settings SET audit_queries = true`)
	start := time.Now()
	result, queryErr := f.query(t, id, `SELECT 1`)
	if queryErr != nil || len(result.Rows) != 1 || time.Since(start) < 700*time.Millisecond {
		t.Errorf("got %v, %v after %s", result, queryErr, time.Since(start))
	}
	// The wait isn't part of how long the query took.
	audittest.Flush(t, f.log)
	var took int
	if err := f.glint.QueryRow(t.Context(), `SELECT duration_ms FROM audit_queries`).Scan(&took); err != nil || took >= 700 {
		t.Errorf("the audit log says it took %d ms, %v", took, err)
	}
}

func TestChangingQueriesAtOnce(t *testing.T) {
	f := newFixture(t)
	id := f.create(t)
	update := func(atOnce uint32) (uint32, error) {
		f.input.QueriesAtOnce = atOnce
		res, err := f.UpdateConnection(admin(t), connect.NewRequest(&glintv1.UpdateConnectionRequest{Id: id, Input: f.input}))
		if err != nil {
			return 0, err
		}
		return res.Msg.Connection.QueriesAtOnce, nil
	}
	if at, err := update(3); err != nil || at != 3 {
		t.Errorf("got %d, %v", at, err)
	}
	if at, err := update(0); err != nil || at != 3 {
		t.Errorf("leaving it out: got %d, %v", at, err)
	}
	if _, err := update(101); connect.CodeOf(err) != connect.CodeInvalidArgument || !strings.Contains(err.Error(), "between 1 and 100") {
		t.Errorf("too many: got %v", err)
	}
	var changes string
	if err := f.glint.QueryRow(t.Context(), `SELECT string_agg(changes::text, ' ') FROM audit_events WHERE action = 'connection_changed'`).Scan(&changes); err != nil ||
		strings.Count(changes, "Queries at once") != 1 || !strings.Contains(changes, `"8"`) || !strings.Contains(changes, `"3"`) {
		t.Errorf("the audit log says %s, %v", changes, err)
	}
}

func TestBigQueryHasNoLimitOnQueriesAtOnce(t *testing.T) {
	f, _ := newBigQuery(t)
	id := f.create(t)
	if at := f.settle(t, id).QueriesAtOnce; at != 0 {
		t.Errorf("got %d", at)
	}
	f.input.QueriesAtOnce = 4
	_, err := f.TestConnection(admin(t), connect.NewRequest(&glintv1.TestConnectionRequest{Input: f.input}))
	if connect.CodeOf(err) != connect.CodeInvalidArgument {
		t.Errorf("setting one: got %v", err)
	}
}

func TestHowManyConnectionsADatabaseAllows(t *testing.T) {
	f := newFixture(t)
	most := func() uint32 {
		t.Helper()
		res, err := f.TestConnection(admin(t), connect.NewRequest(&glintv1.TestConnectionRequest{Input: f.input}))
		if err != nil {
			t.Fatal(err)
		}
		return res.Msg.MostConnections
	}
	var all, reserved uint32
	if err := f.source.QueryRow(t.Context(), `SELECT current_setting('max_connections')::int, current_setting('superuser_reserved_connections')::int`).Scan(&all, &reserved); err != nil {
		t.Fatal(err)
	}
	if got := most(); got != all {
		t.Errorf("a superuser: got %d, want %d", got, all)
	}
	f.reader(t, -1)
	if got := most(); got != all-reserved {
		t.Errorf("no limit of their own: got %d, want %d", got, all-reserved)
	}
	f.exec(t, `ALTER DATABASE `+f.input.Database+` CONNECTION LIMIT 7`)
	if got := most(); got != 7 {
		t.Errorf("the database's limit: got %d, want 7", got)
	}
	f.exec(t, `ALTER ROLE `+f.input.Username+` CONNECTION LIMIT 5`)
	if got := most(); got != 5 {
		t.Errorf("their own limit: got %d, want 5", got)
	}
}
