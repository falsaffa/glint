// Package folders organizes saved work into folders. Each user has a private
// My Folder, and every other folder is shared by the organization.
package folders

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

var (
	// ErrNotFound means the folder doesn't exist, or the user can't see it.
	// The two look the same, so nobody learns about other people's folders.
	ErrNotFound  = errors.New("no such folder")
	ErrNameTaken = errors.New("folder name is taken")
	ErrNotEmpty  = errors.New("folder isn't empty")
	// ErrIntoItself means a folder would end up inside itself.
	ErrIntoItself = errors.New("folder can't move into itself")
	// ErrMyFolder means someone tried to rename, move, or delete a My Folder.
	ErrMyFolder = errors.New("my folder can't change")
)

type Folder struct {
	ID       string
	Name     string
	ParentID string // empty at the top
	// OwnerID is set throughout a user's My Folder, and empty for the organization's folders.
	OwnerID  string
	MyFolder bool
}

// Store keeps folders in the Glint database.
type Store struct {
	pool *pgxpool.Pool
}

func NewStore(pool *pgxpool.Pool) *Store {
	return &Store{pool: pool}
}

const columns = `id, name, coalesce(parent_id::text, ''), coalesce(owner_id::text, ''), my_folder`

func scan(row pgx.Row) (Folder, error) {
	var f Folder
	err := row.Scan(&f.ID, &f.Name, &f.ParentID, &f.OwnerID, &f.MyFolder)
	if errors.Is(err, pgx.ErrNoRows) {
		return Folder{}, ErrNotFound
	}
	return f, err
}

// visible limits a query to the folders a user can see.
const visible = `(owner_id IS NULL OR owner_id = $1)`

// EnsureMyFolder creates the user's My Folder if they don't have one yet.
func (s *Store) EnsureMyFolder(ctx context.Context, userID string) error {
	_, err := s.pool.Exec(ctx, `
		INSERT INTO folders (name, owner_id, my_folder, created_by) VALUES ('My Folder', $1, true, $1)
		ON CONFLICT (owner_id) WHERE my_folder DO NOTHING`, userID)
	return err
}

// List returns every folder the user can see.
func (s *Store) List(ctx context.Context, userID string) ([]Folder, error) {
	rows, err := s.pool.Query(ctx, `SELECT `+columns+` FROM folders WHERE `+visible, userID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Folder, error) { return scan(row) })
}

// Get returns a folder if the user can see it.
func (s *Store) Get(ctx context.Context, userID, id string) (Folder, error) {
	return CanAccess(ctx, s.pool, userID, id, NoLock)
}

// Querier is a pool or a transaction.
type Querier interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// Locks for CanAccess, to keep the folder as it is until the transaction ends.
const (
	NoLock    = ""
	LockShare = " FOR SHARE"
	// LockUpdate is for changing the folder itself.
	LockUpdate = " FOR UPDATE"
)

// CanAccess returns a folder if the user can see it, and ErrNotFound if not.
// Every access to a folder or to what's in it goes through here, so that
// permissions can be added in one place.
func CanAccess(ctx context.Context, q Querier, userID, folderID, lock string) (Folder, error) {
	return scan(q.QueryRow(ctx, `SELECT `+columns+` FROM folders WHERE id = $2 AND `+visible+lock, userID, folderID))
}

// Create adds a folder inside parentID, or at the top of the organization's
// folders if parentID is empty.
func (s *Store) Create(ctx context.Context, userID, parentID, name string) (Folder, error) {
	var created Folder
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		owner := ""
		if parentID != "" {
			// The lock keeps the parent from moving or going away meanwhile.
			parent, err := CanAccess(ctx, tx, userID, parentID, LockShare)
			if err != nil {
				return err
			}
			owner = parent.OwnerID
		}
		var err error
		created, err = scan(tx.QueryRow(ctx, `
			INSERT INTO folders (name, parent_id, owner_id, created_by)
			VALUES ($1, nullif($2, '')::uuid, nullif($3, '')::uuid, $4)
			RETURNING `+columns, name, parentID, owner, userID))
		return err
	})
	return created, constraint(err)
}

func (s *Store) Rename(ctx context.Context, userID, id, name string) (Folder, error) {
	var renamed Folder
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		folder, err := CanAccess(ctx, tx, userID, id, LockUpdate)
		if err != nil {
			return err
		}
		if folder.MyFolder {
			return ErrMyFolder
		}
		renamed, err = scan(tx.QueryRow(ctx, `
			UPDATE folders SET name = $2, updated_at = now() WHERE id = $1 RETURNING `+columns, id, name))
		return err
	})
	return renamed, constraint(err)
}

// Move puts a folder inside parentID, or at the top of the organization's
// folders if parentID is empty. Everything inside it takes the new owner.
func (s *Store) Move(ctx context.Context, userID, id, parentID string) (Folder, error) {
	var moved Folder
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		// Two moves at once could each pass the check below and make a loop
		// together. Moves are rare, so one at a time is fine.
		if _, err := tx.Exec(ctx, `LOCK TABLE folders IN SHARE ROW EXCLUSIVE MODE`); err != nil {
			return err
		}
		folder, err := CanAccess(ctx, tx, userID, id, NoLock)
		if err != nil {
			return err
		}
		if folder.MyFolder {
			return ErrMyFolder
		}
		owner := ""
		if parentID != "" {
			parent, err := CanAccess(ctx, tx, userID, parentID, NoLock)
			if err != nil {
				return err
			}
			owner = parent.OwnerID
			var inside bool
			err = tx.QueryRow(ctx, `
				WITH RECURSIVE above AS (
					SELECT id, parent_id FROM folders WHERE id = $1
					UNION ALL
					SELECT f.id, f.parent_id FROM folders f JOIN above ON f.id = above.parent_id
				)
				SELECT EXISTS (SELECT FROM above WHERE id = $2)`, parentID, id).Scan(&inside)
			if err != nil {
				return err
			}
			if inside {
				return ErrIntoItself
			}
		}
		// One statement, because the checks on each folder need its new parent
		// and owner together.
		_, err = tx.Exec(ctx, `
			WITH RECURSIVE below AS (
				SELECT id FROM folders WHERE id = $1
				UNION ALL
				SELECT f.id FROM folders f JOIN below ON f.parent_id = below.id
			)
			UPDATE folders
			SET owner_id = nullif($3, '')::uuid,
				parent_id = CASE WHEN id = $1 THEN nullif($2, '')::uuid ELSE parent_id END,
				updated_at = CASE WHEN id = $1 THEN now() ELSE updated_at END
			WHERE id IN (SELECT id FROM below)`, id, parentID, owner)
		if err != nil {
			return err
		}
		moved, err = CanAccess(ctx, tx, userID, id, NoLock)
		return err
	})
	return moved, constraint(err)
}

// Delete removes an empty folder.
func (s *Store) Delete(ctx context.Context, userID, id string) error {
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		folder, err := CanAccess(ctx, tx, userID, id, LockUpdate)
		if err != nil {
			return err
		}
		if folder.MyFolder {
			return ErrMyFolder
		}
		_, err = tx.Exec(ctx, `DELETE FROM folders WHERE id = $1`, id)
		return err
	})
	return constraint(err)
}

// constraint turns a broken database constraint into an error that says why.
func constraint(err error) error {
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) {
		return err
	}
	switch {
	case pgErr.Code == "23505" && (pgErr.ConstraintName == "folders_sibling_name_idx" || pgErr.ConstraintName == "folders_top_name_idx"):
		return ErrNameTaken
	// Something still refers to the folder: a folder or chart inside it.
	case pgErr.Code == "23503":
		return ErrNotEmpty
	}
	return err
}
