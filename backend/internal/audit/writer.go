package audit

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
)

const (
	// gather is how long notes wait for others, to be saved together.
	gather = 250 * time.Millisecond
	// tryAgain is how long to wait when the database can't save them.
	tryAgain = time.Second
	// most is how many notes can wait, such as while the database is away.
	most = 20_000
	// longest is how long a try can take, in case the connection is dead.
	longest = time.Minute
)

// Writer saves what happens too often to wait for: opening content, and
// running queries. Whoever does those only leaves a note in memory, which
// takes no trip to the database, so the log never slows them down. Run saves
// the notes in batches, on a connection of its own, so it never takes one from
// a request either.
//
// If Glint is killed, the last notes, from about the last quarter of a second,
// are lost. Stopping it saves them. A nil Writer records nothing.
type Writer struct {
	pool *pgxpool.Pool
	// wake says that there are notes, and hurry not to wait for more.
	wake, hurry chan struct{}
	// clock is only for the goroutine that saves.
	clock clock

	mu      sync.Mutex
	waiting []note
	// lost counts those that didn't fit.
	lost int
}

// note is one thing to save: whichever of its parts is set.
type note struct {
	opened *opening
	start  *Running
	// ended is a query that did, and how.
	ended *Running
	how   ending
	// saved is closed once every note before it is saved.
	saved chan struct{}
}

type opening struct {
	at     time.Time
	origin Origin
	event  Event
}

// NewWriter makes a Writer for pool's database. Nothing is saved until Run.
func NewWriter(pool *pgxpool.Pool) (*Writer, error) {
	cfg := pool.Config()
	cfg.MinConns, cfg.MinIdleConns, cfg.MaxConns = 0, 0, 1
	own, err := pgxpool.NewWithConfig(context.Background(), cfg)
	if err != nil {
		return nil, fmt.Errorf("open the audit log's connection: %w", err)
	}
	return &Writer{pool: own, wake: make(chan struct{}, 1), hurry: make(chan struct{}, 1)}, nil
}

// Opened notes that someone opened content. The same again within an hour
// isn't recorded.
func (w *Writer) Opened(ctx context.Context, t Target, detail string) {
	if w == nil {
		return
	}
	w.add(note{opened: &opening{time.Now(), originOf(ctx), Event{
		Action: glintv1.AuditAction_AUDIT_ACTION_CONTENT_OPENED, Target: t, Detail: detail,
	}}})
}

// Flush saves everything noted so far, so the log can be read or its options
// changed.
func (w *Writer) Flush(ctx context.Context) error {
	if w == nil {
		return nil
	}
	saved := make(chan struct{})
	w.add(note{saved: saved})
	signal(w.hurry)
	select {
	case <-saved:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func signal(c chan struct{}) {
	select {
	case c <- struct{}{}:
	default:
	}
}

// add never waits for the database. It says whether the note fit.
func (w *Writer) add(n note) bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	if len(w.waiting) >= most && (n.opened != nil || n.start != nil) {
		w.lost++
		return false
	}
	w.waiting = append(w.waiting, n)
	signal(w.wake)
	return true
}

// Run saves notes until ctx ends, and then those that are left.
func (w *Writer) Run(ctx context.Context) {
	defer w.pool.Close()
	for {
		select {
		case <-ctx.Done():
			w.finish(ctx)
			return
		case <-w.wake:
		}
		select {
		case <-ctx.Done():
		case <-w.hurry:
		case <-time.After(gather):
		}
		for ctx.Err() == nil && !w.saveWaiting(ctx) {
			select {
			case <-ctx.Done():
			case <-time.After(tryAgain):
			}
		}
	}
}

// finish saves what's left when Glint stops.
func (w *Writer) finish(ctx context.Context) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	if !w.saveWaiting(ctx) {
		w.mu.Lock()
		defer w.mu.Unlock()
		slog.Error("Glint stopped before the last audit entries were saved", "count", len(w.waiting))
	}
}

// saveWaiting saves the notes that are waiting. If the database can't, they
// go on waiting, and it returns false.
func (w *Writer) saveWaiting(ctx context.Context) bool {
	w.mu.Lock()
	notes, lost := w.waiting, w.lost
	w.waiting, w.lost = nil, 0
	w.mu.Unlock()
	if lost > 0 {
		slog.Error("too much was waiting for the audit log, so some of it isn't in there", "count", lost)
	}
	left := w.saveAll(ctx, notes)
	if len(left) == 0 {
		return true
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	w.waiting = append(left, w.waiting...)
	return false
}

// saveAll saves notes together, and returns those to try again later. If the
// database refuses one for what's in it, which trying again wouldn't change,
// only that one is left out.
func (w *Writer) saveAll(ctx context.Context, notes []note) (left []note) {
	if len(notes) == 0 {
		return nil
	}
	try, cancel := context.WithTimeout(ctx, longest)
	err := w.save(try, notes)
	cancel()
	var problem *pgconn.PgError
	switch isProblem := errors.As(err, &problem); {
	case err == nil:
	case !isProblem:
		if ctx.Err() == nil {
			slog.Error("couldn't save to the audit log, so trying again", "count", len(notes), "error", err)
		}
		return notes
	// Invalid data, a broken rule, or more than the database can hold.
	case !strings.Contains("22 23 54", problem.Code[:2]):
		slog.Error("couldn't save to the audit log, so trying again", "count", len(notes), "code", problem.Code)
		return notes
	case len(notes) > 1:
		half := len(notes) / 2
		if left = w.saveAll(ctx, notes[:half]); len(left) > 0 {
			return append(left, notes[half:]...)
		}
		return w.saveAll(ctx, notes[half:])
	default:
		// Not the message, since it can quote what someone wrote.
		slog.Error("the database refused an audit entry, so it isn't in there", "code", problem.Code)
	}
	for _, n := range notes {
		if n.saved != nil {
			close(n.saved)
		}
	}
	return nil
}

// save saves notes in one transaction, or none of them.
func (w *Writer) save(ctx context.Context, notes []note) error {
	var (
		opened  []*opening
		again   = map[string]bool{}
		starts  []*Running
		endings = map[*Running]ending{}
		updates []*Running
	)
	for _, n := range notes {
		switch {
		case n.opened != nil:
			// A dashboard's charts all open it.
			o, t := n.opened.origin, n.opened.event.Target
			key := strings.Join([]string{string(o.Actor.Kind), o.Actor.ID, o.App, o.IP, string(t.Kind), t.ID}, "\x00")
			if !again[key] {
				again[key] = true
				opened = append(opened, n.opened)
			}
		case n.start != nil:
			starts = append(starts, n.start)
		case n.ended != nil:
			endings[n.ended] = n.how
			// Without an ID, it's either in starts or isn't recorded.
			if n.ended.id != 0 {
				updates = append(updates, n.ended)
			}
		}
	}
	if len(opened)+len(starts)+len(updates) == 0 {
		return nil
	}

	ids := map[*Running]int64{}
	err := pgx.BeginFunc(ctx, w.pool, func(tx pgx.Tx) error {
		heard := time.Now()
		// The lock keeps an admin from turning the log off until this is saved,
		// so that turning it off is its last entry.
		var (
			enabled, queries bool
			// now is when this transaction began, as for every now() in it.
			now time.Time
		)
		if err := tx.QueryRow(ctx, `SELECT audit_enabled, audit_queries, now() FROM settings FOR SHARE`).Scan(&enabled, &queries, &now); err != nil {
			return err
		}
		w.clock.hear(now, heard)
		if !enabled {
			opened = nil
		}
		if !enabled || !queries {
			starts = nil
		}
		for _, o := range opened {
			o.event.ago = now.Sub(w.clock.database(o.at))
			if err := RecordHourly(WithOrigin(ctx, o.origin), tx, o.event); err != nil {
				return err
			}
		}
		batch := &pgx.Batch{}
		for _, r := range starts {
			how, ended := endings[r]
			if !ended {
				how.outcome = started
			}
			r.args[agoAt] = now.Sub(w.clock.database(r.since)).Microseconds()
			batch.Queue(insertQuery, append(r.args[:len(r.args):len(r.args)], string(how.outcome), how.code, how.rows, how.took, how.kept)...).
				QueryRow(func(row pgx.Row) error {
					var id int64
					err := row.Scan(&id)
					ids[r] = id
					return err
				})
		}
		for _, r := range updates {
			how := endings[r]
			batch.Queue(`UPDATE audit_queries SET outcome = $2, error_code = $3, rows = $4, duration_ms = $5, kept_from = $6 WHERE event_id = $1`,
				r.id, string(how.outcome), how.code, how.rows, how.took, how.kept)
		}
		return tx.SendBatch(ctx, batch).Close()
	})
	if err != nil {
		return err
	}
	for r, id := range ids {
		// Its SQL isn't needed any more, however long the query runs.
		r.id, r.args = id, nil
	}
	return nil
}
