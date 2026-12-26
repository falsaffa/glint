package connections

import (
	"container/list"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"fmt"
	"log/slog"
	"runtime/debug"
	"sync"
	"time"

	"google.golang.org/protobuf/proto"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
)

// Keep says whether a query's result may be kept, and a kept one used.
type Keep struct {
	// For is the ID of what the query is for, such as a dashboard's chart. What
	// has another ID never gets its result, even for the same SQL.
	For string
	// Time is how old a result can be. Zero keeps and uses none.
	Time time.Duration
	// Refresh asks the database, whatever is kept.
	Refresh bool
}

// Kept has results of queries, to give to whoever asks the same soon after, and
// makes those who ask at the same moment wait for one answer. It's the only
// place where Glint keeps rows from a customer's database, and it's in memory
// so that they're never written to a disk or a backup. A customer has one Glint
// server, so nobody misses what another one keeps. A nil Kept keeps nothing.
type Kept struct {
	most int

	mu   sync.Mutex
	size int
	// results are by key, and used has them with the latest used first.
	results map[key]*list.Element
	used    list.List
	// asking has the queries that others can wait for.
	asking map[key]*asking
}

// key is a hash of everything that decides a query's answer.
type key [sha256.Size]byte

type kept struct {
	key   key
	data  []byte
	ranAt time.Time
	// until is when it's too old for the time last chosen for it.
	until time.Time
}

// asking is a query that hasn't ended.
type asking struct {
	// waiting counts the people who want its answer. At none, it's cancelled.
	waiting int
	cancel  context.CancelFunc
	// done is closed once answer is set, with its result as data for the others.
	done   chan struct{}
	answer answer
	data   []byte
}

// question is a query, and whether its answer may be kept.
type question struct {
	keep   Keep
	conn   Connection
	sql    string
	values []*glintv1.FilterValue
}

// answer is what came of a query.
type answer struct {
	result *glintv1.QueryResult
	// ranAt is when the query ran, and waited is how long it took to get its turn.
	ranAt  time.Time
	waited time.Duration
	err    error
	// shared means that the database wasn't asked for this person.
	shared bool
}

// NewKept keeps results in at most this many bytes of memory. Zero keeps none.
func NewKept(most int) *Kept {
	return &Kept{most: most, results: map[key]*list.Element{}, asking: map[key]*asking{}}
}

// get answers a question with a result that's kept or on its way, or else with
// ask, which asks the database. ask can outlast ctx, if others wait for it.
func (k *Kept) get(ctx context.Context, q question, now func() time.Time, ask func(context.Context) answer) answer {
	if k == nil || k.most <= 0 || q.keep.For == "" {
		return ask(ctx)
	}
	id, err := q.key()
	if err != nil {
		return answer{err: err}
	}
	k.mu.Lock()
	if q.keep.Time <= 0 {
		// One from before this was chosen shouldn't come back if it's undone.
		k.drop(id)
		k.mu.Unlock()
		return ask(ctx)
	}
	if !q.keep.Refresh {
		if found, ok := k.find(id, q.keep.Time, now()); ok {
			k.mu.Unlock()
			return open(found.data, found.ranAt)
		}
	}
	a, shared := k.asking[id], true
	// One that's running already may have read the data before it changed, so a
	// refresh never waits for it.
	if a == nil || q.keep.Refresh {
		a, shared = k.start(ctx, id, q.keep.Time, ask), false
	}
	a.waiting++
	k.mu.Unlock()

	select {
	case <-a.done:
	case <-ctx.Done():
		k.leave(id, a)
		return answer{err: ctx.Err(), shared: shared}
	}
	if !shared {
		return a.answer
	}
	if a.answer.err != nil {
		return answer{err: a.answer.err, shared: true}
	}
	return open(a.data, a.answer.ranAt)
}

// open gives someone a result of their own, since others have it too.
func open(data []byte, ranAt time.Time) answer {
	result := &glintv1.QueryResult{}
	if err := proto.Unmarshal(data, result); err != nil {
		return answer{err: fmt.Errorf("read a kept result: %w", err), shared: true}
	}
	return answer{result: result, ranAt: ranAt, shared: true}
}

// start asks the database apart from ctx, so that whoever asked first can leave
// without taking the answer from the rest. The caller holds the lock.
func (k *Kept) start(ctx context.Context, id key, keep time.Duration, ask func(context.Context) answer) *asking {
	ctx, cancel := context.WithCancel(context.WithoutCancel(ctx))
	a := &asking{cancel: cancel, done: make(chan struct{})}
	k.asking[id] = a
	go func() {
		defer cancel()
		a.answer = safely(ctx, ask)
		if a.answer.err == nil {
			a.data, a.answer.err = proto.Marshal(a.answer.result)
		}
		k.mu.Lock()
		if k.asking[id] == a {
			delete(k.asking, id)
		}
		if a.answer.err == nil {
			k.add(&kept{key: id, data: a.data, ranAt: a.answer.ranAt, until: a.answer.ranAt.Add(keep)})
		}
		k.mu.Unlock()
		close(a.done)
	}()
	return a
}

// safely turns a panic into an error, as the server does for a request. Outside
// one, it would stop Glint. What it says isn't logged, since it can quote data.
func safely(ctx context.Context, ask func(context.Context) answer) (a answer) {
	defer func() {
		if recover() != nil {
			slog.Error("a query panicked", "stack", string(debug.Stack()))
			a = answer{err: fmt.Errorf("a query panicked")}
		}
	}()
	return ask(ctx)
}

// leave gives up waiting. A query that nobody waits for is cancelled.
func (k *Kept) leave(id key, a *asking) {
	k.mu.Lock()
	defer k.mu.Unlock()
	if a.waiting--; a.waiting > 0 {
		return
	}
	if k.asking[id] == a {
		delete(k.asking, id)
	}
	a.cancel()
}

// find returns a result that isn't older than keep. The caller holds the lock.
func (k *Kept) find(id key, keep time.Duration, now time.Time) (*kept, bool) {
	e := k.results[id]
	if e == nil {
		return nil, false
	}
	r := e.Value.(*kept)
	// The time may have been changed since it was kept.
	r.until = r.ranAt.Add(keep)
	if !now.Before(r.until) {
		k.drop(id)
		return nil, false
	}
	k.used.MoveToFront(e)
	return r, true
}

// add keeps a result, unless there's a later one. Those used longest ago make
// room for it. The caller holds the lock.
func (k *Kept) add(r *kept) {
	if e := k.results[r.key]; e != nil && e.Value.(*kept).ranAt.After(r.ranAt) {
		return
	}
	k.drop(r.key)
	if r.bytes() > k.most {
		return
	}
	k.results[r.key] = k.used.PushFront(r)
	k.size += r.bytes()
	for k.size > k.most {
		k.drop(k.used.Back().Value.(*kept).key)
	}
}

// drop forgets a result, if it's there. The caller holds the lock.
func (k *Kept) drop(id key) {
	if e := k.results[id]; e != nil {
		delete(k.results, id)
		k.size -= k.used.Remove(e).(*kept).bytes()
	}
}

// bytes is about what a result takes, with what it takes to find it.
func (r *kept) bytes() int { return len(r.data) + 300 }

// KeepClean forgets results once they're too old, until ctx ends.
func (k *Kept) KeepClean(ctx context.Context) {
	tick := time.NewTicker(time.Minute)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			k.clean(time.Now())
		}
	}
}

func (k *Kept) clean(now time.Time) {
	k.mu.Lock()
	defer k.mu.Unlock()
	for id, e := range k.results {
		if !now.Before(e.Value.(*kept).until) {
			k.drop(id)
		}
	}
}

// key tells questions apart. Saving a connection's settings changes when it
// changed, and so every key, since its database may be another one.
func (q question) key() (key, error) {
	h := sha256.New()
	write := func(part []byte) {
		// Its length keeps the end of one part from passing for the next.
		h.Write(binary.BigEndian.AppendUint64(nil, uint64(len(part))))
		h.Write(part)
	}
	for _, part := range []string{q.keep.For, q.conn.ID, q.conn.ChangedAt.UTC().Format(time.RFC3339Nano), q.sql} {
		write([]byte(part))
	}
	for _, v := range q.values {
		// As chosen, so "last 7 days" is the same question a moment later.
		data, err := proto.MarshalOptions{Deterministic: true}.Marshal(v)
		if err != nil {
			return key{}, err
		}
		write(data)
	}
	return key(h.Sum(nil)), nil
}
