// Package folders organizes saved work into folders. Folders grant access to
// users and groups, which internal/access works out. Each user has a My
// Folder, private until they share it.
package folders

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/access"
	"github.com/falsaffa/glint/backend/internal/auth"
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
	// ErrDenied means the user has access, but not enough for what they tried.
	ErrDenied = access.ErrDenied
	// ErrTopLevel means the user may not create folders at the top level.
	ErrTopLevel = errors.New("can't create top-level folders")
)

type Folder struct {
	ID       string
	Name     string
	ParentID string // empty at the top
	// OwnerID is set throughout a user's My Folder, and empty for the organization's folders.
	OwnerID  string
	MyFolder bool
	// OwnerName is the name of the user whose My Folder it's in.
	OwnerName string
	// Level is the user's access to it, or None if it only shows the way to
	// something inside it.
	Level access.Level
}

// Store keeps folders in the Glint database.
type Store struct {
	pool *pgxpool.Pool
}

func NewStore(pool *pgxpool.Pool) *Store {
	return &Store{pool: pool}
}

const columns = `id, name, coalesce(parent_id::text, ''), coalesce(owner_id::text, ''), my_folder,
	coalesce((SELECT u.name FROM users u WHERE u.id = folders.owner_id), '')`

func scan(row pgx.Row) (Folder, error) {
	var f Folder
	err := row.Scan(&f.ID, &f.Name, &f.ParentID, &f.OwnerID, &f.MyFolder, &f.OwnerName)
	if errors.Is(err, pgx.ErrNoRows) {
		return Folder{}, ErrNotFound
	}
	return f, err
}

// EnsureMyFolder creates the user's My Folder if they don't have one yet.
func (s *Store) EnsureMyFolder(ctx context.Context, userID string) error {
	_, err := s.pool.Exec(ctx, `
		INSERT INTO folders (name, owner_id, my_folder, created_by) VALUES ('My Folder', $1, true, $1)
		ON CONFLICT (owner_id) WHERE my_folder DO NOTHING`, userID)
	return err
}

// List returns every folder the user has access to, and the folders above
// those, with Level None, which show only the way to them.
func (s *Store) List(ctx context.Context) ([]Folder, error) {
	var list []Folder
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		levels, err := access.Levels(ctx, tx, auth.CurrentUser(ctx))
		if err != nil {
			return err
		}
		ids := make([]string, 0, len(levels))
		for id := range levels {
			ids = append(ids, id)
		}
		rows, err := tx.Query(ctx, `SELECT `+columns+` FROM folders WHERE id = ANY($1::uuid[])`, ids)
		if err != nil {
			return err
		}
		list, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (Folder, error) {
			f, err := scan(row)
			f.Level = levels[f.ID]
			return f, err
		})
		return err
	})
	return list, err
}

// Counted is a folder with how many users and groups it grants access to directly.
type Counted struct {
	Folder
	Grants int
}

// ListAll returns every folder, for an admin in Settings › Content, with the
// admin's own access to each.
func (s *Store) ListAll(ctx context.Context) ([]Counted, error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	var list []Counted
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		levels, err := access.Levels(ctx, tx, auth.CurrentUser(ctx))
		if err != nil {
			return err
		}
		rows, err := tx.Query(ctx, `SELECT `+columns+`,
				(SELECT count(*) FROM folder_grants g WHERE g.folder_id = folders.id)::int
			FROM folders ORDER BY lower(name), id`)
		if err != nil {
			return err
		}
		list, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (Counted, error) {
			var c Counted
			f := &c.Folder
			err := row.Scan(&f.ID, &f.Name, &f.ParentID, &f.OwnerID, &f.MyFolder, &f.OwnerName, &c.Grants)
			f.Level = levels[f.ID]
			return c, err
		})
		return err
	})
	return list, err
}

// Get returns a folder if the user has access to it.
func (s *Store) Get(ctx context.Context, id string) (Folder, error) {
	return CanAccess(ctx, s.pool, id, access.Viewer, NoLock)
}

// Querier is a pool or a transaction.
type Querier = access.Querier

// Locks for CanAccess, to keep the folder as it is until the transaction ends.
const (
	NoLock    = ""
	LockShare = " FOR SHARE"
	// LockUpdate is for changing the folder itself.
	LockUpdate = " FOR UPDATE"
)

// CanAccess returns a folder if the signed-in user has at least need on it.
// Without access it returns ErrNotFound, and with less it returns ErrDenied.
// Every access to a folder or to what's in it goes through here.
func CanAccess(ctx context.Context, q Querier, folderID string, need access.Level, lock string) (Folder, error) {
	f, err := scan(q.QueryRow(ctx, `SELECT `+columns+` FROM folders WHERE id = $1`+lock, folderID))
	if err != nil {
		return Folder{}, err
	}
	f.Level, err = access.Require(ctx, q, auth.CurrentUser(ctx), folderID, need)
	if errors.Is(err, access.ErrNotFound) {
		return Folder{}, ErrNotFound
	}
	return f, err
}

// requireTopLevel checks that the user may create folders at the top level.
func requireTopLevel(ctx context.Context, q Querier) error {
	ok, err := access.CanCreateTopLevel(ctx, q, auth.CurrentUser(ctx))
	if err != nil {
		return err
	}
	if !ok {
		return ErrTopLevel
	}
	return nil
}

// Create adds a folder inside parentID, or at the top of the organization's
// folders if parentID is empty.
// Whoever creates a folder is its Admin, so a folder never starts with no one
// to manage it.
func (s *Store) Create(ctx context.Context, parentID, name string) (Folder, error) {
	userID := auth.CurrentUser(ctx).ID
	var created Folder
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		owner := ""
		if parentID != "" {
			// The lock keeps the parent from moving or going away meanwhile.
			parent, err := CanAccess(ctx, tx, parentID, access.Editor, LockShare)
			if err != nil {
				return err
			}
			owner = parent.OwnerID
		} else if err := requireTopLevel(ctx, tx); err != nil {
			return err
		}
		var err error
		created, err = scan(tx.QueryRow(ctx, `
			INSERT INTO folders (name, parent_id, owner_id, created_by)
			VALUES ($1, nullif($2, '')::uuid, nullif($3, '')::uuid, $4)
			RETURNING `+columns, name, parentID, owner, userID))
		if err != nil {
			return err
		}
		if err := access.GrantUser(ctx, tx, created.ID, userID, access.Admin); err != nil {
			return err
		}
		if created.Level, err = access.Folder(ctx, tx, auth.CurrentUser(ctx), created.ID); err != nil {
			return err
		}
		return Record(ctx, tx, glintv1.AuditAction_AUDIT_ACTION_CONTENT_CREATED, created.Target(), parentID)
	})
	return created, constraint(err)
}

func (s *Store) Rename(ctx context.Context, id, name string) (Folder, error) {
	var renamed Folder
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		folder, err := CanAccess(ctx, tx, id, access.Admin, LockUpdate)
		if err != nil {
			return err
		}
		if folder.MyFolder {
			return ErrMyFolder
		}
		renamed, err = scan(tx.QueryRow(ctx, `
			UPDATE folders SET name = $2, updated_at = now() WHERE id = $1 RETURNING `+columns, id, name))
		if err != nil {
			return err
		}
		renamed.Level = folder.Level
		return RecordChange(ctx, tx, renamed.Target(), ContentChange{Name: folder.Name, FolderID: folder.ParentID, NewFolderID: renamed.ParentID})
	})
	return renamed, constraint(err)
}

// Move puts a folder inside parentID, or at the top of the organization's
// folders if parentID is empty. Everything inside it takes the new owner. It
// needs Admin on the folder, and Editor where it goes.
func (s *Store) Move(ctx context.Context, id, parentID string) (Folder, error) {
	var moved Folder
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		// Two moves at once could each pass the check below and make a loop
		// together. Moves are rare, so one at a time is fine.
		if _, err := tx.Exec(ctx, `LOCK TABLE folders IN SHARE ROW EXCLUSIVE MODE`); err != nil {
			return err
		}
		folder, err := CanAccess(ctx, tx, id, access.Admin, NoLock)
		if err != nil {
			return err
		}
		if folder.MyFolder {
			return ErrMyFolder
		}
		owner := ""
		if parentID == "" {
			if err := requireTopLevel(ctx, tx); err != nil {
				return err
			}
		} else {
			parent, err := CanAccess(ctx, tx, parentID, access.Editor, NoLock)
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
		moved, err = scan(tx.QueryRow(ctx, `SELECT `+columns+` FROM folders WHERE id = $1`, id))
		if err != nil {
			return err
		}
		if moved.Level, err = access.Folder(ctx, tx, auth.CurrentUser(ctx), id); err != nil {
			return err
		}
		return RecordChange(ctx, tx, moved.Target(), ContentChange{Name: folder.Name, FolderID: folder.ParentID, NewFolderID: parentID})
	})
	return moved, constraint(err)
}

// Delete removes an empty folder. It needs Editor on the folder it's in, or
// Admin on the folder itself at the top level.
func (s *Store) Delete(ctx context.Context, id string) error {
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		folder, err := CanAccess(ctx, tx, id, access.Viewer, LockUpdate)
		if err != nil {
			return err
		}
		if folder.MyFolder {
			return ErrMyFolder
		}
		if folder.ParentID == "" {
			if folder.Level < access.Admin {
				return ErrDenied
			}
		} else if _, err := CanAccess(ctx, tx, folder.ParentID, access.Editor, NoLock); errors.Is(err, ErrNotFound) {
			// They can see this folder through its own grants, but not the folder it's in.
			return ErrDenied
		} else if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM folders WHERE id = $1`, id); err != nil {
			return err
		}
		return Record(ctx, tx, glintv1.AuditAction_AUDIT_ACTION_CONTENT_DELETED, folder.Target(), folder.ParentID)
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
