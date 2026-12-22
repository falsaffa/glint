// Package access answers who may do what: a user's level on a folder, after
// their role caps it. It is the only package that reads the grant tables.
//
// A user's access to a folder is the highest level granted on it, or on any
// folder above it, to them, to a group they're in, or to Everyone. The owner of
// a My Folder is Admin of everything in it. Their role then caps the level, so
// a Viewer can only ever view. Access only grows going down a tree.
package access

import (
	"context"
	"errors"

	"connectrpc.com/connect"
	"github.com/jackc/pgx/v5"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
)

// Level is access to a folder, from least to most.
type Level int

const (
	// None means no access. A folder shown on the way to something has None.
	None Level = iota
	Viewer
	Editor
	Admin
)

func (l Level) String() string {
	return [...]string{"none", "viewer", "editor", "admin"}[l]
}

// ToProto is the API's name for a level.
func (l Level) ToProto() glintv1.FolderAccess {
	return glintv1.FolderAccess(l)
}

// FromProto reads a level from a request. It reports false for none.
func FromProto(a glintv1.FolderAccess) (Level, bool) {
	l := Level(a)
	return l, l >= Viewer && l <= Admin
}

var (
	// ErrNotFound means the folder doesn't exist, or the user has no access to
	// it. The two look the same, so IDs don't reveal what exists.
	ErrNotFound = errors.New("no such folder")
	// ErrDenied means the user has access, but less than they need.
	ErrDenied = errors.New("not enough access")
)

// Querier is a pool or a transaction.
type Querier interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
}

// Cap limits a level to what a role can ever do.
func Cap(role auth.Role, l Level) Level {
	if role == auth.RoleViewer && l > Viewer {
		return Viewer
	}
	return l
}

// holds is true for a grant g to user $1, to a group they're in, or to Everyone.
const holds = `(g.user_id = $1
	OR g.group_id IN (SELECT m.group_id FROM group_members m WHERE m.user_id = $1)
	OR g.group_id IN (SELECT e.id FROM groups e WHERE e.everyone))`

// owns is true when user $1 owns the My Folder that folder f is in. A Viewer's
// own My Folder is hidden until their role changes, so they don't count.
const owns = `(f.owner_id = $1 AND $2)`

// ownerCounts says whether a user's own My Folder gives them access.
func ownerCounts(user auth.User) bool {
	return user.Role != auth.RoleViewer
}

// Folder returns the user's level on a folder: None if it doesn't exist or
// they have no access.
func Folder(ctx context.Context, q Querier, user auth.User, folderID string) (Level, error) {
	var level Level
	err := q.QueryRow(ctx, `
		WITH RECURSIVE up AS (
			SELECT f.id, f.parent_id, `+owns+` AS owned FROM folders f WHERE f.id = $3
			UNION ALL
			SELECT f.id, f.parent_id, false FROM folders f JOIN up ON f.id = up.parent_id
		)
		SELECT greatest(
			coalesce((SELECT max(g.level) FROM folder_grants g WHERE g.folder_id IN (SELECT id FROM up) AND `+holds+`), 0),
			CASE WHEN EXISTS (SELECT FROM up WHERE owned) THEN 3 ELSE 0 END)`,
		user.ID, ownerCounts(user), folderID,
	).Scan(&level)
	if err != nil {
		return None, err
	}
	return Cap(user.Role, level), nil
}

// Require checks that the user has at least need on a folder. It returns
// ErrNotFound without access, and ErrDenied with too little.
func Require(ctx context.Context, q Querier, user auth.User, folderID string, need Level) (Level, error) {
	level, err := Folder(ctx, q, user, folderID)
	if err != nil {
		return None, err
	}
	if level == None {
		return None, ErrNotFound
	}
	if level < need {
		return level, ErrDenied
	}
	return level, nil
}

// Levels returns the user's level on every folder they have access to, and
// None for the folders above those, which show only the way to them. Folders
// missing from it are hidden from them.
func Levels(ctx context.Context, q Querier, user auth.User) (map[string]Level, error) {
	rows, err := q.Query(ctx, `
		WITH RECURSIVE granted AS (
			SELECT g.folder_id AS id, g.level FROM folder_grants g WHERE `+holds+`
			UNION ALL
			SELECT f.id, 3 FROM folders f WHERE f.my_folder AND `+owns+`
		),
		down AS (
			SELECT id, level FROM granted
			UNION ALL
			SELECT f.id, down.level FROM folders f JOIN down ON f.parent_id = down.id
		),
		levels AS (SELECT id, max(level) AS level FROM down GROUP BY id),
		above AS (
			SELECT f.parent_id AS id FROM folders f JOIN levels l ON l.id = f.id WHERE f.parent_id IS NOT NULL
			UNION
			SELECT f.parent_id FROM folders f JOIN above a ON f.id = a.id WHERE f.parent_id IS NOT NULL
		)
		SELECT id, level FROM levels
		UNION ALL
		SELECT id, 0 FROM above WHERE id NOT IN (SELECT id FROM levels)`,
		user.ID, ownerCounts(user))
	if err != nil {
		return nil, err
	}
	out := map[string]Level{}
	var (
		id    string
		level Level
	)
	_, err = pgx.ForEachRow(rows, []any{&id, &level}, func() error {
		out[id] = Cap(user.Role, level)
		return nil
	})
	return out, err
}

// CanCreateTopLevel reports whether the user may create folders at the top
// level, which Settings decides: Editors and admins, or admins only.
func CanCreateTopLevel(ctx context.Context, q Querier, user auth.User) (bool, error) {
	switch user.Role {
	case auth.RoleAdmin:
		return true, nil
	case auth.RoleViewer:
		return false, nil
	}
	var who string
	if err := q.QueryRow(ctx, `SELECT top_level_folders FROM settings`).Scan(&who); err != nil {
		return false, err
	}
	return who == "editors", nil
}

// Fail turns ErrDenied into an error to show, saying what the action needed.
func Fail(err error, what string) error {
	if errors.Is(err, ErrDenied) {
		return auth.Tell(connect.CodePermissionDenied, "You don't have the access to "+what+".")
	}
	return err
}
