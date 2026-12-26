package contexts

import (
	"cmp"
	"context"
	"log/slog"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"connectrpc.com/connect"
	"github.com/jackc/pgx/v5"
	"google.golang.org/protobuf/types/known/timestamppb"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/search"
)

const (
	// keptFor is how long a word stays after it was last looked up.
	keptFor = "90 days"
	// leastTimes is how often a word is looked up before it's listed, so that
	// one odd lookup doesn't fill the list.
	leastTimes = 2
	// maxMissing is how many words are listed, and maxLookups how many are read
	// for that, the latest first.
	maxMissing, maxLookups = 100, 1000
	// maxLookupsEach is how many words are kept for one person.
	maxLookupsEach = 500
)

// lookup is a word that someone's AI app looked up, without a definition.
type lookup struct {
	word, connectionID, userID string
	times                      int64
	last                       time.Time
}

// keepLookups counts words that weren't found, once each.
func (s *Store) keepLookups(ctx context.Context, userID, connectionID string, words []string) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `DELETE FROM context_lookups WHERE last_at < now() - interval '`+keptFor+`'`); err != nil {
			return err
		}
		names := make([]string, len(words))
		for i, word := range words {
			names[i] = sameName(word)
		}
		// In one order, so that two lookups at once don't wait for each other.
		slices.Sort(names)
		for _, word := range slices.Compact(names) {
			if utf8.RuneCountInString(word) > maxNameLength {
				continue
			}
			if _, err := tx.Exec(ctx, `
				INSERT INTO context_lookups (word, connection_id, user_id)
				SELECT $1, nullif($2, '')::uuid, $3::uuid
				WHERE (SELECT count(*) FROM context_lookups WHERE user_id = $3::uuid) < $4
					OR EXISTS (SELECT 1 FROM context_lookups WHERE user_id = $3::uuid AND word = $1 AND connection_id IS NOT DISTINCT FROM nullif($2, '')::uuid)
				ON CONFLICT (user_id, word, connection_id) DO UPDATE SET times = context_lookups.times + 1, last_at = now()`,
				word, connectionID, userID, maxLookupsEach); err != nil {
				return err
			}
		}
		return nil
	})
}

func (s *Store) lookups(ctx context.Context) ([]lookup, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT word, coalesce(connection_id::text, ''), user_id::text, times, last_at FROM context_lookups
		WHERE last_at >= now() - interval '`+keptFor+`' ORDER BY last_at DESC, word LIMIT $1`, maxLookups)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (lookup, error) {
		var l lookup
		err := row.Scan(&l.word, &l.connectionID, &l.userID, &l.times, &l.last)
		return l, err
	})
}

func (s *Store) unneeded(ctx context.Context) ([]string, error) {
	rows, err := s.pool.Query(ctx, `SELECT word FROM context_unneeded_words`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[string])
}

// Dismiss keeps a word off the list for good.
func (s *Store) Dismiss(ctx context.Context, userID, word string) error {
	_, err := s.pool.Exec(ctx, `INSERT INTO context_unneeded_words (word, marked_by) VALUES ($1, $2) ON CONFLICT DO NOTHING`, sameName(word), userID)
	return storeError(err)
}

// noteMissing remembers what an AI app looked up and nobody has approved a
// meaning for. The app has its answer either way, so a problem is only logged.
func (s *Service) noteMissing(ctx context.Context, connectionID string, words []string) {
	// Only business words belong here. Someone's address isn't one.
	words = slices.DeleteFunc(words, func(word string) bool {
		return strings.Contains(word, "@") || !strings.ContainsFunc(word, unicode.IsLetter) || strings.ContainsFunc(word, unicode.IsControl)
	})
	if len(words) == 0 || !auth.FromApp(ctx) {
		return
	}
	if err := s.Store.keepLookups(ctx, auth.CurrentUser(ctx).ID, connectionID, words); err != nil {
		slog.Error("couldn't keep what an AI app looked up", "error", err)
	}
}

// missing is one word on the list, for one connection.
type missing struct {
	word, connectionID string
	people             map[string]bool
	times              int64
	last               time.Time
}

func (s *Service) ListMissingContext(ctx context.Context, _ *connect.Request[glintv1.ListMissingContextRequest]) (*connect.Response[glintv1.ListMissingContextResponse], error) {
	const action = "list missing context"
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	v, err := s.viewer(ctx)
	if err != nil {
		return nil, fail(action, err)
	}
	looked, err := s.Store.lookups(ctx)
	if err != nil {
		return nil, fail(action, err)
	}
	unneeded, err := s.Store.unneeded(ctx)
	if err != nil {
		return nil, fail(action, err)
	}
	entries, err := s.Store.List(ctx, reader(ctx))
	if err != nil {
		return nil, fail(action, err)
	}

	res := &glintv1.ListMissingContextResponse{}
	named := map[string]bool{"": true}
	for _, m := range group(looked, unneeded) {
		if m.times < leastTimes || len(res.Words) == maxMissing {
			continue
		}
		defined, own := v.definitions(entries, m)
		if defined {
			continue
		}
		res.Words = append(res.Words, &glintv1.MissingWord{
			Word: m.word, ConnectionId: m.connectionID, People: int32(len(m.people)), Times: m.times,
			LastAt: timestamppb.New(m.last), Own: own,
		})
		if !named[m.connectionID] {
			named[m.connectionID] = true
			res.Connections = append(res.Connections, &glintv1.ContextConnection{Id: m.connectionID, Name: v.names[m.connectionID]})
		}
	}
	return connect.NewResponse(res), nil
}

// group puts the ways to write a word together, such as "churn" and "churns",
// for each connection. Words that need no definition are left out. Those that
// most people looked up come first.
func group(looked []lookup, unneeded []string) []*missing {
	// The spelling that was looked up most names the group, or the shorter of two,
	// which is rarely the plural.
	slices.SortStableFunc(looked, func(a, b lookup) int {
		return cmp.Or(cmp.Compare(b.times, a.times), cmp.Compare(len(a.word), len(b.word)))
	})
	phrases := slices.Clone(unneeded)
	for _, l := range looked {
		phrases = append(phrases, l.word)
	}
	type place struct {
		first        int
		connectionID string
	}
	first := search.GroupSame(phrases)
	groups := map[place]*missing{}
	var out []*missing
	for i, l := range looked {
		at := place{first[len(unneeded)+i], l.connectionID}
		if at.first < len(unneeded) {
			continue
		}
		m := groups[at]
		if m == nil {
			m = &missing{word: phrases[at.first], connectionID: l.connectionID, people: map[string]bool{}}
			groups[at] = m
			out = append(out, m)
		}
		m.people[l.userID] = true
		m.times += l.times
		if l.last.After(m.last) {
			m.last = l.last
		}
	}
	slices.SortStableFunc(out, func(a, b *missing) int {
		return cmp.Or(cmp.Compare(len(b.people), len(a.people)), cmp.Compare(b.times, a.times), strings.Compare(a.word, b.word))
	})
	return out
}

// definitions says whether the organization has defined a word by now, and
// which of people's own entries define it.
func (v viewer) definitions(entries []Entry, m *missing) (defined bool, own []*glintv1.ContextSummary) {
	for _, e := range entries {
		if !e.Type.defines() || m.connectionID != "" && !e.appliesOn(m.connectionID) {
			continue
		}
		if found := search.Closest(m.word, []search.Named{{Names: e.names()}}); len(found) == 0 || found[0].Close != search.IsName {
			continue
		}
		if e.OwnerID == "" {
			return true, nil
		}
		own = append(own, v.summary(e))
	}
	return false, own
}

func (s *Service) DismissMissingWord(ctx context.Context, req *connect.Request[glintv1.DismissMissingWordRequest]) (*connect.Response[glintv1.DismissMissingWordResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	word, err := cleanName(req.Msg.Word)
	if err != nil {
		return nil, err
	}
	if err := s.Store.Dismiss(ctx, auth.CurrentUser(ctx).ID, word); err != nil {
		return nil, fail("dismiss missing word", err)
	}
	return connect.NewResponse(&glintv1.DismissMissingWordResponse{}), nil
}
