// Package notifications serves what's under the bell in the header: what each
// user was told about, and which of it they've read. Package notify writes it.
package notifications

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/notify"
)

// PageSize is how many List returns at once.
const PageSize = 20

type Notification struct {
	ID        int64
	Title     string
	Detail    string
	Target    notify.Target
	CreatedAt time.Time
	Read      bool
}

// Store reads notifications from the Glint database, for the signed-in user.
type Store struct {
	pool *pgxpool.Pool
}

func NewStore(pool *pgxpool.Pool) *Store {
	return &Store{pool: pool}
}

// theirs limits every query to what the user may see: their own, without
// what's only for admins unless they're one now.
const theirs = ` user_id = $1 AND (NOT for_admins OR $2)`

func who(ctx context.Context) (string, bool) {
	user := auth.CurrentUser(ctx)
	return user.ID, user.Role == auth.RoleAdmin
}

// List returns a page of notifications, newest first, that are older than the
// one with the ID before, or from the newest if it's 0. more says whether
// there are older ones still.
func (s *Store) List(ctx context.Context, before int64) (list []Notification, more bool, err error) {
	user, admin := who(ctx)
	rows, err := s.pool.Query(ctx, `
		SELECT id, title, detail, target_kind, coalesce(target_id::text, ''), created_at, read_at IS NOT NULL
		FROM notifications WHERE`+theirs+` AND ($3::bigint = 0 OR id < $3)
		ORDER BY id DESC LIMIT $4`, user, admin, before, PageSize+1)
	if err != nil {
		return nil, false, err
	}
	list, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (Notification, error) {
		var n Notification
		err := row.Scan(&n.ID, &n.Title, &n.Detail, &n.Target.Kind, &n.Target.ID, &n.CreatedAt, &n.Read)
		return n, err
	})
	if len(list) > PageSize {
		return list[:PageSize], true, err
	}
	return list, false, err
}

// Unread counts those not yet read.
func (s *Store) Unread(ctx context.Context) (int, error) {
	user, admin := who(ctx)
	var n int
	err := s.pool.QueryRow(ctx, `SELECT count(*) FROM notifications WHERE`+theirs+` AND read_at IS NULL`, user, admin).Scan(&n)
	return n, err
}

// MarkRead marks some as read. Those already read keep when they were.
func (s *Store) MarkRead(ctx context.Context, ids []int64) error {
	user, admin := who(ctx)
	_, err := s.pool.Exec(ctx, `UPDATE notifications SET read_at = now() WHERE`+theirs+` AND read_at IS NULL AND id = ANY($3)`, user, admin, ids)
	return err
}

// MarkAllRead marks every one as read.
func (s *Store) MarkAllRead(ctx context.Context) error {
	user, admin := who(ctx)
	_, err := s.pool.Exec(ctx, `UPDATE notifications SET read_at = now() WHERE`+theirs+` AND read_at IS NULL`, user, admin)
	return err
}
