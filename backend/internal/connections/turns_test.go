package connections

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/source"
	"github.com/falsaffa/glint/backend/internal/source/bigquery"
	"github.com/falsaffa/glint/backend/internal/source/clickhouse"
	"github.com/falsaffa/glint/backend/internal/source/postgres"
)

// shop is a connection that runs most queries at once.
func shop(most int) Connection {
	return Connection{ID: "shop", Source: postgres.Config{MaxQueries: most}}
}

func as(ctx context.Context, person string) context.Context {
	return auth.WithUser(ctx, auth.User{ID: person})
}

// queued runs queries that each take a second, on a fake clock, and keeps the
// order they started in.
type queued struct {
	turns
	mu      sync.Mutex
	started []string
}

func (q *queued) soFar() []string {
	q.mu.Lock()
	defer q.mu.Unlock()
	return slices.Clone(q.started)
}

// ask starts asking for a query, and returns once it's running or in line. Each
// is a moment after the last, so that no two end together.
func (q *queued) ask(ctx context.Context, conn Connection, person, name string) {
	time.Sleep(time.Millisecond)
	go q.run(as(ctx, person), conn, func() error {
		q.mu.Lock()
		q.started = append(q.started, name)
		q.mu.Unlock()
		time.Sleep(time.Second)
		return nil
	})
	synctest.Wait()
}

// expect waits until nothing is running, and checks the order.
func (q *queued) expect(t *testing.T, want string) {
	t.Helper()
	time.Sleep(time.Minute)
	synctest.Wait()
	if got := strings.Join(q.soFar(), " "); got != want {
		t.Errorf("started %s, want %s", got, want)
	}
	if len(q.lines) != 0 {
		t.Errorf("%d lines are left", len(q.lines))
	}
}

func TestWhoeverHasTheFewestRunningIsNext(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var q queued
		for i := range 5 {
			q.ask(t.Context(), shop(2), "ada", fmt.Sprintf("ada%d", i))
		}
		q.ask(t.Context(), shop(2), "ben", "ben0")
		q.ask(t.Context(), shop(2), "ben", "ben1")
		q.ask(t.Context(), shop(2), "vera", "vera0")
		// Ben and Vera go before the rest of Ada's, though hers have waited longer.
		q.expect(t, "ada0 ada1 ben0 vera0 ada2 ben1 ada3 ada4")
	})
}

func TestClickHouseTakesTurnsToo(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var q queued
		conn := Connection{ID: "events", Source: clickhouse.Config{MaxQueries: 2}}
		q.ask(t.Context(), conn, "ada", "a1")
		q.ask(t.Context(), conn, "ada", "a2")
		q.ask(t.Context(), conn, "ada", "a3")
		if got := strings.Join(q.soFar(), " "); got != "a1 a2" {
			t.Errorf("started %s, want a1 a2", got)
		}
		q.expect(t, "a1 a2 a3")
	})
}

func TestTurnsGoAroundWithOnePlace(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var q queued
		for i := range 4 {
			q.ask(t.Context(), shop(1), "ada", fmt.Sprintf("ada%d", i))
		}
		for i := range 2 {
			q.ask(t.Context(), shop(1), "ben", fmt.Sprintf("ben%d", i))
		}
		q.ask(t.Context(), shop(1), "vera", "vera0")
		q.expect(t, "ada0 ben0 vera0 ada1 ben1 ada2 ada3")
	})
}

func TestConnectionsHaveTheirOwnLines(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var q queued
		other := shop(1)
		other.ID = "other"
		q.ask(t.Context(), shop(1), "ada", "shop0")
		q.ask(t.Context(), shop(1), "ada", "shop1")
		q.ask(t.Context(), other, "ada", "other0")
		// Google lines up BigQuery's own.
		for i := range 3 {
			q.ask(t.Context(), Connection{ID: "warehouse", Source: bigquery.Config{}}, "ada", fmt.Sprintf("bigquery%d", i))
		}
		q.expect(t, "shop0 other0 bigquery0 bigquery1 bigquery2 shop1")
	})
}

func TestCancellingLeavesTheLine(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var q queued
		q.ask(t.Context(), shop(1), "ada", "ada0")
		ctx, cancel := context.WithCancel(as(t.Context(), "ben"))
		failed := make(chan error, 1)
		go func() {
			_, err := q.run(ctx, shop(1), func() error { t.Error("it ran"); return nil })
			failed <- err
		}()
		synctest.Wait()
		q.ask(t.Context(), shop(1), "vera", "vera0")
		cancel()
		if err := <-failed; !errors.Is(err, context.Canceled) {
			t.Errorf("got %v", err)
		}
		q.expect(t, "ada0 vera0")
	})
}

func TestAChangedLimitCountsFromTheNextQuery(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var q queued
		for i := range 4 {
			q.ask(t.Context(), shop(1), "ada", fmt.Sprintf("ada%d", i))
		}
		q.ask(t.Context(), shop(3), "ada", "ada4")
		if got := q.soFar(); len(got) != 3 {
			t.Errorf("after raising it to 3, these run: %v", got)
		}
		time.Sleep(time.Second)
		synctest.Wait()
		q.ask(t.Context(), shop(1), "ada", "ada5")
		// ada3 and ada4 were running already.
		if got := q.soFar(); len(got) != 5 {
			t.Errorf("after lowering it to 1, these have run: %v", got)
		}
		time.Sleep(time.Minute)
		synctest.Wait()
		if got := q.soFar(); len(got) != 6 || len(q.lines) != 0 {
			t.Errorf("ran %v, with %d lines left", got, len(q.lines))
		}
	})
}

func TestWaitingEnds(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var q turns
		took := func(d time.Duration) {
			go q.run(as(t.Context(), "ada"), shop(1), func() error { time.Sleep(d); return nil })
			synctest.Wait()
		}
		run := func(read func() error) (time.Duration, error) { return q.run(as(t.Context(), "ben"), shop(1), read) }

		took(29 * time.Second)
		waited, err := run(func() error { return nil })
		if err != nil || waited != 29*time.Second {
			t.Errorf("waiting 29 seconds: waited %s, and got %v", waited, err)
		}

		took(time.Hour)
		waited, err = run(func() error { t.Error("it ran"); return nil })
		var connectErr *source.ConnectError
		if !errors.As(err, &connectErr) || err.Error() != "This database is busy with other queries. Try again in a moment." || waited != maxWait {
			t.Errorf("waiting too long: waited %s, and got %v", waited, err)
		}
		time.Sleep(time.Hour)
		synctest.Wait()

		// The database itself allows no more connections, for a while.
		full := source.NewConnectError("full", source.ErrFull)
		began := time.Now()
		waited, err = run(func() error {
			if time.Since(began) < 5*time.Second {
				return full
			}
			time.Sleep(40 * time.Second) // Its own time isn't cut short.
			return nil
		})
		if err != nil || waited != 5*time.Second {
			t.Errorf("full for 5 seconds: waited %s, and got %v", waited, err)
		}
		if waited, err = run(func() error { return full }); err != error(full) || waited != maxWait {
			t.Errorf("full for long: waited %s, and got %v", waited, err)
		}
		if len(q.lines) != 0 {
			t.Errorf("%d lines are left", len(q.lines))
		}
	})
}

// TestEverythingTakesItsTurn looks for code that reads a customer's database
// without waiting for its turn.
func TestEverythingTakesItsTurn(t *testing.T) {
	direct := regexp.MustCompile(`\bSource\.(Query|ReadSchema)\(`)
	found := 0
	for _, dir := range []string{"..", "../../cmd"} {
		err := filepath.WalkDir(dir, func(path string, _ os.DirEntry, err error) error {
			if err != nil || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
				return err
			}
			code, err := os.ReadFile(path)
			if err != nil {
				return err
			}
			uses := len(direct.FindAll(code, -1))
			if filepath.Base(path) == "turns.go" {
				found += uses
			} else if uses > 0 {
				t.Errorf("%s reads a customer's database directly. Use Store.query or Store.readSchema, which wait for their turn.", path)
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	if found != 2 {
		t.Errorf("found %d uses in turns.go, want 2: is this test still looking for the right thing?", found)
	}
}
