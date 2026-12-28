package connections

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"sync"
	"time"

	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/source"
	"github.com/falsaffa/glint/backend/internal/source/clickhouse"
	"github.com/falsaffa/glint/backend/internal/source/mongodb"
	"github.com/falsaffa/glint/backend/internal/source/postgres"
)

const (
	// maxWait is how long a query waits to run. With its own 30 seconds, that
	// stays within the minute after which many proxies give up.
	maxWait = 30 * time.Second
	// fullRetry is how soon to try a database again that allowed no more
	// connections.
	fullRetry = 500 * time.Millisecond
)

var errBusy = source.NewConnectError("This database is busy with other queries. Try again in a moment.", nil)

// query runs a statement on conn's database when it's its turn, and says how
// long that took to come. Everything that reads a customer's database goes through here,
// typesAsked, or readSchema, so that Glint never runs more at once than the connection allows.
func (s *Store) query(ctx context.Context, conn Connection, sql string, params []source.Param, limits source.Limits) (result *source.Result, waited time.Duration, err error) {
	asked := time.Now()
	waited, err = s.turns.run(ctx, conn, func() (err error) {
		// A database that's waking up gets what's left of the time to wait.
		limits.Wait = max(0, maxWait-time.Since(asked))
		result, err = conn.Source.Query(ctx, sql, params, limits)
		return err
	})
	return result, waited, err
}

// typesAsked asks ClickHouse what types columns hold, when it's its turn. Each
// SQL is as clickhouse.Config.TypeAsked wants it.
func (s *Store) typesAsked(ctx context.Context, conn Connection, asks []string, limits source.Limits) (types []string, err error) {
	cfg, ok := conn.Source.(clickhouse.Config)
	if !ok {
		return nil, fmt.Errorf("connection %s isn't to ClickHouse", conn.ID)
	}
	asked := time.Now()
	_, err = s.turns.run(ctx, conn, func() error {
		types = nil
		for _, sql := range asks {
			limits.Wait = max(0, maxWait-time.Since(asked))
			typ, err := cfg.TypeAsked(ctx, sql, limits)
			if err != nil {
				return err
			}
			types = append(types, typ)
		}
		return nil
	})
	return types, err
}

// readSchema reads the schema of conn's database when it's its turn, and then
// within limit.
func (s *Store) readSchema(ctx context.Context, conn Connection, limit time.Duration) (schema *source.Schema, err error) {
	_, err = s.turns.run(ctx, conn, func() (err error) {
		ctx, cancel := context.WithTimeout(ctx, limit)
		defer cancel()
		schema, err = conn.Source.ReadSchema(ctx)
		return err
	})
	return schema, err
}

// turns lets only so many queries run at once on each connection's database.
// The others wait in line. It's kept in memory, since a customer has one Glint
// server.
type turns struct {
	mu sync.Mutex
	// lines has the connections with queries running, by their ID.
	lines map[string]*line
}

type line struct {
	most, running int
	// turns counts those given so far.
	turns int
	// people has everyone who had a turn since the line began, by their ID.
	people map[string]person
	// waiting starts with whoever has waited longest.
	waiting []*waiter
}

type person struct {
	running int
	// last is which turn was their latest. Zero is none.
	last int
}

type waiter struct {
	person string
	// ready is closed when it's their turn.
	ready chan struct{}
}

// run calls read, which opens one connection to conn's database, when it's its
// turn. It says how long that took to come.
func (t *turns) run(ctx context.Context, conn Connection, read func() error) (waited time.Duration, err error) {
	var most int
	switch cfg := conn.Source.(type) {
	case postgres.Config:
		most = cfg.MaxQueries
	case clickhouse.Config:
		most = cfg.MaxQueries
	case mongodb.Config:
		most = cfg.MaxQueries
	default:
		// Google lines up BigQuery's queries itself.
		return 0, read()
	}
	asked := time.Now()
	patience, stop := context.WithTimeout(ctx, maxWait)
	defer stop()
	gaveUp := func(why error) (time.Duration, error) {
		if ctx.Err() != nil {
			return time.Since(asked), ctx.Err()
		}
		slog.Warn("a query gave up waiting for its turn", "connection", conn.ID, "full", errors.Is(why, source.ErrFull))
		return time.Since(asked), why
	}
	// An AI app's queries are its person's. A schema sync is nobody's.
	done := t.take(patience, conn.ID, auth.CurrentUser(ctx).ID, most)
	if done == nil {
		return gaveUp(errBusy)
	}
	defer done()
	for {
		waited = time.Since(asked)
		err = read()
		if !errors.Is(err, source.ErrFull) {
			return waited, err
		}
		select {
		case <-patience.Done():
			return gaveUp(err)
		case <-time.After(fullRetry):
		}
	}
}

// take waits for a user's turn on a connection, of which there are most at
// once. It returns what to call afterwards, or nil if ctx ended first.
func (t *turns) take(ctx context.Context, connectionID, user string, most int) (done func()) {
	w := &waiter{person: user, ready: make(chan struct{})}
	t.mu.Lock()
	l := t.lines[connectionID]
	if l == nil {
		l = &line{people: map[string]person{}}
		if t.lines == nil {
			t.lines = map[string]*line{}
		}
		t.lines[connectionID] = l
	}
	// An admin may have changed it since the last query.
	l.most = max(most, 1)
	l.waiting = append(l.waiting, w)
	l.advance()
	t.mu.Unlock()

	select {
	case <-w.ready:
	case <-ctx.Done():
		t.mu.Lock()
		i := slices.Index(l.waiting, w)
		if i >= 0 {
			l.waiting = slices.Delete(l.waiting, i, i+1)
		}
		t.mu.Unlock()
		if i >= 0 {
			return nil
		}
		// Its turn came just then.
	}
	return func() {
		t.mu.Lock()
		defer t.mu.Unlock()
		l.running--
		p := l.people[user]
		p.running--
		l.people[user] = p
		l.advance()
		if l.running == 0 {
			delete(t.lines, connectionID)
		}
	}
}

// advance starts as many as there's room for. Whoever has the fewest running
// goes first, and among equals whoever's last turn was longest ago, so one
// person's many queries don't hold up another's first.
func (l *line) advance() {
	for l.running < l.most && len(l.waiting) > 0 {
		next := 0
		for i, w := range l.waiting {
			a, b := l.people[w.person], l.people[l.waiting[next].person]
			if a.running < b.running || a.running == b.running && a.last < b.last {
				next = i
			}
		}
		w := l.waiting[next]
		l.waiting = slices.Delete(l.waiting, next, next+1)
		l.running++
		l.turns++
		l.people[w.person] = person{running: l.people[w.person].running + 1, last: l.turns}
		close(w.ready)
	}
}
