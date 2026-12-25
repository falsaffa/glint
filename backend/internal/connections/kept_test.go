package connections

import (
	"context"
	"errors"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
)

// keeper answers questions from a database that takes a second, on a fake
// clock, and says how many times it was asked.
type keeper struct {
	*Kept
	asked atomic.Int32
	// fails is whether the database does.
	fails bool
}

func newKeeper() *keeper { return &keeper{Kept: NewKept(10_000)} }

// want is a question about a chart, whose results are kept for an hour.
func want(chart string) question {
	return question{keep: Keep{For: chart, Time: time.Hour}, conn: Connection{ID: "shop"}, sql: "SELECT 1"}
}

func (q question) refreshed() question {
	q.keep.Refresh = true
	return q
}

func (q question) within(d time.Duration) question {
	q.keep.Time = d
	return q
}

// ask returns which time the database was asked that it got the answer from,
// or 0 for an error.
func (k *keeper) ask(ctx context.Context, q question) int {
	a := k.get(ctx, q, time.Now, func(ctx context.Context) answer {
		n, ranAt := k.asked.Add(1), time.Now()
		select {
		case <-time.After(time.Second):
		case <-ctx.Done():
			return answer{err: ctx.Err()}
		}
		if k.fails {
			return answer{err: errors.New("broken")}
		}
		return answer{result: &glintv1.QueryResult{DurationMs: int64(n)}, ranAt: ranAt}
	})
	if a.err != nil {
		return 0
	}
	return int(a.result.DurationMs)
}

func (k *keeper) expect(t *testing.T, what string, q question, answer int) {
	t.Helper()
	if got := k.ask(t.Context(), q); got != answer {
		t.Errorf("%s: got answer %d, want %d", what, got, answer)
	}
}

func TestAResultIsKeptForItsTime(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		k := newKeeper()
		k.expect(t, "first", want("a"), 1)
		time.Sleep(58 * time.Minute)
		k.expect(t, "within the hour", want("a"), 1)
		time.Sleep(2 * time.Minute)
		k.expect(t, "after the hour", want("a"), 2)

		// The time is the one chosen now.
		time.Sleep(10 * time.Minute)
		k.expect(t, "a longer time", want("a").within(24*time.Hour), 2)
		k.expect(t, "a shorter time", want("a").within(5*time.Minute), 3)
		// Midnight is nothing special.
		time.Sleep(23 * time.Hour)
		k.expect(t, "the next day", want("a").within(24*time.Hour), 3)
		time.Sleep(23 * time.Hour)
		k.expect(t, "after a whole day", want("a").within(24*time.Hour), 4)

		// Turned off, it's gone, and doesn't come back.
		k.expect(t, "off", want("a").within(0), 5)
		k.expect(t, "on again", want("a").within(24*time.Hour), 6)
	})
}

func TestOnlyTheSameQuestionGetsAKeptResult(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		k := newKeeper()
		region := func(names ...string) []*glintv1.FilterValue {
			return []*glintv1.FilterValue{{Targets: []string{"region"}, Value: &glintv1.FilterValue_Text{Text: &glintv1.TextValues{Values: names}}}}
		}
		by := func(unit glintv1.GrainUnit) []*glintv1.FilterValue {
			return []*glintv1.FilterValue{{Targets: []string{"month"}, Value: &glintv1.FilterValue_Grain{Grain: &glintv1.TimeGrain{Unit: unit}}}}
		}
		north, south, other, changed, elsewhere := want("a"), want("a"), want("a"), want("a"), want("a")
		north.values, south.values = region("North"), region("South")
		weekly, monthly := want("a"), want("a")
		weekly.values, monthly.values = by(glintv1.GrainUnit_GRAIN_UNIT_WEEK), by(glintv1.GrainUnit_GRAIN_UNIT_MONTH)
		other.sql = "SELECT 2"
		changed.conn.ChangedAt = time.Now()
		elsewhere.conn.ID = "warehouse"
		all := map[string]question{
			"plain": want("a"), "another chart": want("b"), "north": north, "south": south,
			"by week": weekly, "by month": monthly,
			"other SQL": other, "a changed connection": changed, "another connection": elsewhere,
		}
		answers := map[string]int{}
		for name, q := range all {
			answers[name] = k.ask(t.Context(), q)
		}
		if got := int(k.asked.Load()); got != len(all) {
			t.Errorf("asked %d times, want %d", got, len(all))
		}
		for name, q := range all {
			k.expect(t, name, q, answers[name])
		}
	})
}

func TestPeopleAskingTogetherShareAnAnswer(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		k := newKeeper()
		got := make(chan int, 10)
		for range 10 {
			go func() { got <- k.ask(t.Context(), want("a")) }()
		}
		for range 10 {
			if n := <-got; n != 1 {
				t.Errorf("got answer %d", n)
			}
		}
		// An error is everyone's, and isn't kept.
		k.fails = true
		for range 10 {
			go func() { got <- k.ask(t.Context(), want("b")) }()
		}
		for range 10 {
			if n := <-got; n != 0 {
				t.Errorf("got answer %d, want an error", n)
			}
		}
		if n := k.asked.Load(); n != 2 {
			t.Errorf("asked %d times, want 2", n)
		}
		k.fails = false
		k.expect(t, "after an error", want("b"), 3)
	})
}

func TestLeavingDoesntTakeTheAnswerFromOthers(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		k := newKeeper()
		first, leave := context.WithCancel(t.Context())
		second, leaveToo := context.WithCancel(t.Context())
		got := make(chan int, 2)
		go func() { got <- k.ask(first, want("a")) }()
		synctest.Wait()
		go func() { got <- k.ask(second, want("a")) }()
		synctest.Wait()
		leave()
		if n := <-got; n != 0 {
			t.Errorf("the first got answer %d after leaving", n)
		}
		if n := <-got; n != 1 {
			t.Errorf("the second got answer %d", n)
		}

		// Once everyone has left, it's cancelled, and nobody joins it.
		ended := make(chan error, 1)
		first, leave = context.WithCancel(t.Context())
		go k.get(first, want("b"), time.Now, func(ctx context.Context) answer {
			<-ctx.Done()
			ended <- ctx.Err()
			time.Sleep(time.Second)
			return answer{err: ctx.Err()}
		})
		synctest.Wait()
		leave()
		if err := <-ended; !errors.Is(err, context.Canceled) {
			t.Errorf("got %v", err)
		}
		k.expect(t, "asking again", want("b"), 2)
		leaveToo()
	})
}

func TestRefreshingAsksAgain(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		k := newKeeper()
		k.expect(t, "first", want("a"), 1)
		k.expect(t, "refreshing", want("a").refreshed(), 2)
		k.expect(t, "the next person", want("a"), 2)

		// If it fails, the older one is still there for others.
		k.fails = true
		k.expect(t, "a refresh that fails", want("a").refreshed(), 0)
		k.fails = false
		k.expect(t, "the next person after it failed", want("a"), 2)

		// It never waits for one that began before it.
		got := make(chan int, 1)
		go func() { got <- k.ask(t.Context(), want("b")) }()
		time.Sleep(500 * time.Millisecond)
		k.expect(t, "while another runs", want("b").refreshed(), 5)
		if n := <-got; n != 4 {
			t.Errorf("the other got answer %d", n)
		}
		k.expect(t, "afterwards", want("b"), 5)

		// One that began earlier and ends later isn't what's kept.
		slow := func(context.Context) answer {
			ranAt := time.Now()
			time.Sleep(time.Minute)
			return answer{result: &glintv1.QueryResult{DurationMs: 99}, ranAt: ranAt}
		}
		go k.get(t.Context(), want("c"), time.Now, slow)
		synctest.Wait()
		time.Sleep(time.Second)
		k.expect(t, "a quick refresh", want("c").refreshed(), 6)
		time.Sleep(2 * time.Minute)
		k.expect(t, "after the slow one ended", want("c"), 6)
	})
}

func TestKeptResultsStayWithinTheirMemory(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		k := NewKept(10_000)
		big := func(id string, size int) bool {
			asked := false
			k.get(t.Context(), want(id), time.Now, func(context.Context) answer {
				asked = true
				return answer{result: &glintv1.QueryResult{Columns: []*glintv1.ResultColumn{{Name: strings.Repeat("x", size)}}}, ranAt: time.Now()}
			})
			if k.size > 10_000 || len(k.results) != k.used.Len() {
				t.Errorf("it holds %d bytes, in %d and %d", k.size, len(k.results), k.used.Len())
			}
			return asked
		}
		big("a", 4000)
		big("b", 4000)
		big("a", 4000)
		// It needs the room of whichever was used longest ago, which is b.
		big("c", 4000)
		if big("a", 4000) || !big("b", 4000) {
			t.Error("the wrong one made room")
		}
		// One that's too big for all of it takes no room from the others.
		first, second := big("d", 20_000), big("d", 20_000)
		if !first || !second || big("b", 4000) {
			t.Error("one that doesn't fit was kept, or pushed others out")
		}

		k.clean(time.Now().Add(time.Hour))
		if k.size != 0 || len(k.results) != 0 {
			t.Errorf("%d bytes are left after their time", k.size)
		}
		k = NewKept(0)
		if first, second = big("a", 10), big("a", 10); !first || !second {
			t.Error("with no memory, one was kept")
		}
	})
}

func TestAPanicIsAnError(t *testing.T) {
	k := NewKept(10_000)
	a := k.get(t.Context(), want("a"), time.Now, func(context.Context) answer { panic("oh no") })
	if a.err == nil || strings.Contains(a.err.Error(), "oh no") {
		t.Errorf("got %v", a.err)
	}
}
