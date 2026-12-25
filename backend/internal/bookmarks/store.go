// Package bookmarks keeps each user's own list of charts, dashboards,
// documents, and folders they want close at hand, in the order they choose.
package bookmarks

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/falsaffa/glint/backend/internal/access"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/folders"
)

// Max is how many bookmarks a user can have.
const Max = 200

var (
	// ErrNotFound means the item doesn't exist, or the user can't see it.
	ErrNotFound = errors.New("no such item")
	ErrTooMany  = errors.New("too many bookmarks")
)

// Kind is what a bookmark is for. It's also the start of its column's name.
type Kind string

const (
	Chart     Kind = "chart"
	Dashboard Kind = "dashboard"
	Document  Kind = "document"
	Folder    Kind = "folder"
)

// column is the bookmarks column for a kind. It's safe to put in SQL.
func (k Kind) column() string {
	switch k {
	case Chart, Dashboard, Document, Folder:
		return string(k) + "_id"
	}
	panic("unknown kind of bookmark: " + k)
}

// Item is something that can be bookmarked.
type Item struct {
	Kind Kind
	ID   string
}

type Bookmark struct {
	Item
	Name       string
	ChartType  string
	FolderName string // empty for a folder at the top
}

// Store keeps bookmarks in the Glint database, for the signed-in user.
type Store struct {
	pool *pgxpool.Pool
}

func NewStore(pool *pgxpool.Pool) *Store {
	return &Store{pool: pool}
}

// inOrder reads the user's bookmarks as they arranged them.
const inOrder = ` ORDER BY b.position, b.created_at, coalesce(b.chart_id, b.dashboard_id, b.document_id, b.folder_id)`

// List returns the user's bookmarks, without those they can't see now.
func (s *Store) List(ctx context.Context) ([]Bookmark, error) {
	var out []Bookmark
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		var err error
		out, err = list(ctx, tx)
		return err
	})
	return out, err
}

func list(ctx context.Context, tx pgx.Tx) ([]Bookmark, error) {
	user := auth.CurrentUser(ctx)
	levels, err := access.Levels(ctx, tx, user)
	if err != nil {
		return nil, err
	}
	// Charts, dashboards, and documents shared on their own, apart from their folders.
	shared := map[Kind]map[string]access.Level{}
	for kind, as := range shareable {
		if shared[kind], err = access.GrantedItems(ctx, tx, user, as); err != nil {
			return nil, err
		}
	}
	// "at" is the folder that gives access, and "within" the one to name.
	rows, err := tx.Query(ctx, `
		SELECT `+kindOf+`,
			coalesce(b.chart_id, b.dashboard_id, b.document_id, b.folder_id)::text,
			coalesce(c.name, d.name, doc.name, ''), coalesce(c.config->>'type', ''),
			at.id::text, at.name, at.my_folder, coalesce(at.owner_id::text, ''), coalesce(at_owner.name, ''),
			coalesce(within.name, ''), coalesce(within.my_folder, false), coalesce(within.owner_id::text, ''), coalesce(within_owner.name, '')
		FROM bookmarks b
		LEFT JOIN charts c ON c.id = b.chart_id
		LEFT JOIN dashboards d ON d.id = b.dashboard_id
		LEFT JOIN documents doc ON doc.id = b.document_id
		JOIN folders at ON at.id = coalesce(c.folder_id, d.folder_id, doc.folder_id, b.folder_id)
		LEFT JOIN users at_owner ON at_owner.id = at.owner_id
		LEFT JOIN folders within ON within.id = CASE WHEN b.folder_id IS NULL THEN at.id ELSE at.parent_id END
		LEFT JOIN users within_owner ON within_owner.id = within.owner_id
		WHERE b.user_id = $1`+inOrder, user.ID)
	if err != nil {
		return nil, err
	}
	var (
		out        []Bookmark
		b          Bookmark
		at, within folders.Folder
	)
	_, err = pgx.ForEachRow(rows, []any{
		&b.Kind, &b.ID, &b.Name, &b.ChartType,
		&at.ID, &at.Name, &at.MyFolder, &at.OwnerID, &at.OwnerName,
		&within.Name, &within.MyFolder, &within.OwnerID, &within.OwnerName,
	}, func() error {
		inFolder := levels[at.ID] >= access.Viewer
		if !inFolder && shared[b.Kind][b.ID] < access.Viewer {
			return nil
		}
		found := b
		if b.Kind == Folder {
			found.Name = at.NameFor(user.ID)
		}
		// Something shared on its own doesn't show its folder.
		if inFolder {
			found.FolderName = within.NameFor(user.ID)
		}
		out = append(out, found)
		return nil
	})
	return out, err
}

// change runs f with the user's bookmarks locked, so two changes at once don't
// mix, and returns the list after it.
func (s *Store) change(ctx context.Context, f func(tx pgx.Tx, userID string) error) ([]Bookmark, error) {
	var out []Bookmark
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		userID := auth.CurrentUser(ctx).ID
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('glint.bookmarks'), hashtext($1))`, userID); err != nil {
			return err
		}
		if err := f(tx, userID); err != nil {
			return err
		}
		var err error
		out, err = list(ctx, tx)
		return err
	})
	return out, err
}

// Add bookmarks an item the user can see, after their other bookmarks.
func (s *Store) Add(ctx context.Context, item Item) ([]Bookmark, error) {
	return s.change(ctx, func(tx pgx.Tx, userID string) error {
		if kind, ok := shareable[item.Kind]; ok {
			if err := access.CanOpen(ctx, tx, auth.CurrentUser(ctx), kind, item.ID); err != nil {
				if errors.Is(err, access.ErrNotFound) {
					return ErrNotFound
				}
				return err
			}
			return add(ctx, tx, userID, item)
		}
		var folderID string
		err := tx.QueryRow(ctx, `SELECT id FROM folders WHERE id = $1`, item.ID).Scan(&folderID)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if _, err := access.Require(ctx, tx, auth.CurrentUser(ctx), folderID, access.Viewer); err != nil {
			if errors.Is(err, access.ErrNotFound) {
				return ErrNotFound
			}
			return err
		}
		return add(ctx, tx, userID, item)
	})
}

// shareable is the kinds of bookmark that can be shared on their own, apart
// from their folder.
var shareable = map[Kind]access.Kind{Chart: access.Chart, Dashboard: access.Dashboard, Document: access.Document}

// kindOf is a bookmark's kind, in SQL.
const kindOf = `CASE WHEN b.chart_id IS NOT NULL THEN 'chart' WHEN b.dashboard_id IS NOT NULL THEN 'dashboard'
	WHEN b.document_id IS NOT NULL THEN 'document' ELSE 'folder' END`

// add bookmarks an item the user can see, after their other bookmarks.
func add(ctx context.Context, tx pgx.Tx, userID string, item Item) error {
	if _, err := tx.Exec(ctx, fmt.Sprintf(`
		INSERT INTO bookmarks (user_id, %s, position)
		SELECT $1, $2, coalesce(max(position) + 1, 0) FROM bookmarks WHERE user_id = $1
		ON CONFLICT DO NOTHING`, item.Kind.column()), userID, item.ID); err != nil {
		return err
	}
	var n int
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM bookmarks WHERE user_id = $1`, userID).Scan(&n); err != nil {
		return err
	}
	if n > Max {
		return ErrTooMany
	}
	return nil
}

// Remove removes a bookmark, if it's there.
func (s *Store) Remove(ctx context.Context, item Item) ([]Bookmark, error) {
	return s.change(ctx, func(tx pgx.Tx, userID string) error {
		_, err := tx.Exec(ctx, fmt.Sprintf(`DELETE FROM bookmarks WHERE user_id = $1 AND %s = $2`, item.Kind.column()), userID, item.ID)
		return err
	})
}

// Reorder puts items in the order given. Bookmarks it doesn't name, such as
// those the user can't see now, keep their places.
func (s *Store) Reorder(ctx context.Context, items []Item) ([]Bookmark, error) {
	return s.change(ctx, func(tx pgx.Tx, userID string) error {
		rows, err := tx.Query(ctx, `
			SELECT `+kindOf+`,
				coalesce(b.chart_id, b.dashboard_id, b.document_id, b.folder_id)::text
			FROM bookmarks b WHERE b.user_id = $1`+inOrder, userID)
		if err != nil {
			return err
		}
		all, err := pgx.CollectRows(rows, pgx.RowToStructByPos[Item])
		if err != nil {
			return err
		}
		batch := &pgx.Batch{}
		for i, item := range arrange(all, items) {
			batch.Queue(fmt.Sprintf(`UPDATE bookmarks SET position = $3 WHERE user_id = $1 AND %s = $2`, item.Kind.column()), userID, item.ID, i)
		}
		return tx.SendBatch(ctx, batch).Close()
	})
}

// arrange puts the wanted items, in order, into the places they have in all.
// Those not in all, or named twice, are ignored.
func arrange(all, wanted []Item) []Item {
	left := map[Item]bool{}
	for _, item := range all {
		left[item] = true
	}
	var order []Item
	moved := map[Item]bool{}
	for _, item := range wanted {
		if left[item] && !moved[item] {
			moved[item] = true
			order = append(order, item)
		}
	}
	out := make([]Item, len(all))
	next := 0
	for i, item := range all {
		if moved[item] {
			item = order[next]
			next++
		}
		out[i] = item
	}
	return out
}
