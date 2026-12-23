package search

import (
	"context"
	"fmt"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
)

const (
	// maxRecent is how many recently opened items are listed.
	maxRecent = 10
	// keptRecent is how many are kept, so that some are left to list when the
	// user loses access to others.
	keptRecent = 50
)

// recentColumn is where recently_opened keeps a kind, or empty if it doesn't.
// It's safe to put in SQL.
func recentColumn(kind glintv1.SearchKind) string {
	i := slices.IndexFunc(sources, func(s source) bool { return s.kind == kind })
	if i < 0 {
		return ""
	}
	return sources[i].recent
}

// RecordOpened notes that the user opened an item they can see. Its kind must
// be one that's kept.
func (s *Store) RecordOpened(ctx context.Context, kind glintv1.SearchKind, id string) error {
	found, err := s.visible(ctx, only{kinds: []glintv1.SearchKind{kind}, ids: []string{id}})
	if err != nil {
		return err
	}
	if len(found) == 0 {
		return ErrNotFound
	}
	column, userID := recentColumn(kind), auth.CurrentUser(ctx).ID
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, fmt.Sprintf(`
			INSERT INTO recently_opened (user_id, %[1]s, opened_at) VALUES ($1, $2, clock_timestamp())
			ON CONFLICT (user_id, %[1]s) WHERE %[1]s IS NOT NULL DO UPDATE SET opened_at = excluded.opened_at`, column), userID, id); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `
			DELETE FROM recently_opened WHERE user_id = $1 AND opened_at < (
				SELECT opened_at FROM recently_opened WHERE user_id = $1 ORDER BY opened_at DESC OFFSET $2 LIMIT 1)`, userID, keptRecent-1)
		return err
	})
}

// Recent returns what the user opened last, latest first, without what they
// can't see now.
func (s *Store) Recent(ctx context.Context) ([]Result, error) {
	var (
		kinds   []glintv1.SearchKind
		columns []string
	)
	for _, src := range sources {
		if src.recent != "" {
			kinds = append(kinds, src.kind)
			columns = append(columns, src.recent)
		}
	}
	rows, err := s.pool.Query(ctx, `SELECT coalesce(`+strings.Join(columns, ", ")+`)::text
		FROM recently_opened WHERE user_id = $1 ORDER BY opened_at DESC`, auth.CurrentUser(ctx).ID)
	if err != nil {
		return nil, err
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil || len(ids) == 0 {
		return nil, err
	}
	items, err := s.visible(ctx, only{kinds: kinds, ids: ids})
	if err != nil {
		return nil, err
	}
	slices.SortFunc(items, func(a, b item) int { return slices.Index(ids, a.ID) - slices.Index(ids, b.ID) })
	var out []Result
	for _, it := range items[:min(len(items), maxRecent)] {
		out = append(out, Result{item: it})
	}
	return out, nil
}
