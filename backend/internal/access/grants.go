package access

import (
	"cmp"
	"context"
	"errors"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/falsaffa/glint/backend/internal/auth"
)

// Principal is a user or a group that can be granted access. Exactly one of
// UserID and GroupID is set.
type Principal struct {
	UserID  string
	GroupID string
	Name    string
	// Email and Role are a user's.
	Email string
	Role  auth.Role
	// Everyone is true for the built-in group every user is in.
	Everyone bool
}

// Key identifies the principal among both users and groups.
func (p Principal) Key() string {
	if p.UserID != "" {
		return "user:" + p.UserID
	}
	return "group:" + p.GroupID
}

// Grant gives a principal a level.
type Grant struct {
	Principal
	Level Level
}

// Inherited is a grant on a folder above, which passes down.
type Inherited struct {
	Grant
	FolderID   string
	FolderName string
}

// ErrUnknownPrincipal means a grant names a user or group that doesn't exist.
var ErrUnknownPrincipal = errors.New("no such user or group")

// principals reads the names of users and groups.
func principals(ctx context.Context, q Querier, userIDs, groupIDs []string) (map[string]Principal, error) {
	out := map[string]Principal{}
	rows, err := q.Query(ctx, `SELECT id::text, name, email, role FROM users WHERE id = ANY($1::uuid[])`, userIDs)
	if err != nil {
		return nil, err
	}
	var p Principal
	if _, err := pgx.ForEachRow(rows, []any{&p.UserID, &p.Name, &p.Email, &p.Role}, func() error {
		out[p.Key()] = p
		return nil
	}); err != nil {
		return nil, err
	}
	rows, err = q.Query(ctx, `SELECT id::text, name, everyone FROM groups WHERE id = ANY($1::uuid[])`, groupIDs)
	if err != nil {
		return nil, err
	}
	var g Principal
	_, err = pgx.ForEachRow(rows, []any{&g.GroupID, &g.Name, &g.Everyone}, func() error {
		out[g.Key()] = g
		return nil
	})
	return out, err
}

// sortGrants puts Everyone first, then groups, then users, each by name.
func sortGrants[T interface{ grant() Grant }](list []T) {
	rank := func(g Grant) int {
		switch {
		case g.Everyone:
			return 0
		case g.GroupID != "":
			return 1
		}
		return 2
	}
	slices.SortFunc(list, func(a, b T) int {
		x, y := a.grant(), b.grant()
		return cmp.Or(cmp.Compare(rank(x), rank(y)), cmp.Compare(strings.ToLower(x.Name), strings.ToLower(y.Name)), cmp.Compare(x.Key(), y.Key()))
	})
}

func (g Grant) grant() Grant     { return g }
func (i Inherited) grant() Grant { return i.Grant }

type rawGrant struct {
	userID, groupID, folderID, folderName string
	level                                 Level
}

// named fills in the principals of raw grants.
func named(ctx context.Context, q Querier, raw []rawGrant) ([]Inherited, error) {
	var userIDs, groupIDs []string
	for _, r := range raw {
		if r.userID != "" {
			userIDs = append(userIDs, r.userID)
		} else {
			groupIDs = append(groupIDs, r.groupID)
		}
	}
	found, err := principals(ctx, q, userIDs, groupIDs)
	if err != nil {
		return nil, err
	}
	out := make([]Inherited, 0, len(raw))
	for _, r := range raw {
		key := Principal{UserID: r.userID, GroupID: r.groupID}.Key()
		out = append(out, Inherited{Grant: Grant{Principal: found[key], Level: r.level}, FolderID: r.folderID, FolderName: r.folderName})
	}
	return out, nil
}

func collectRaw(rows pgx.Rows) ([]rawGrant, error) {
	var (
		out []rawGrant
		r   rawGrant
	)
	_, err := pgx.ForEachRow(rows, []any{&r.userID, &r.groupID, &r.level, &r.folderID, &r.folderName}, func() error {
		out = append(out, r)
		return nil
	})
	return out, err
}

const grantColumns = `coalesce(g.user_id::text, ''), coalesce(g.group_id::text, ''), g.level, g.folder_id::text, f.name`

// Grants returns the grants on a folder itself.
func Grants(ctx context.Context, q Querier, folderID string) ([]Grant, error) {
	rows, err := q.Query(ctx, `
		SELECT `+grantColumns+` FROM folder_grants g JOIN folders f ON f.id = g.folder_id
		WHERE g.folder_id = $1`, folderID)
	if err != nil {
		return nil, err
	}
	raw, err := collectRaw(rows)
	if err != nil {
		return nil, err
	}
	list, err := named(ctx, q, raw)
	if err != nil {
		return nil, err
	}
	out := make([]Grant, len(list))
	for i, g := range list {
		out[i] = g.Grant
	}
	sortGrants(out)
	return out, nil
}

// InheritedGrants returns the grants a folder inherits from the folders above
// it: for each principal, the highest, from the nearest folder that grants it.
func InheritedGrants(ctx context.Context, q Querier, folderID string) ([]Inherited, error) {
	rows, err := q.Query(ctx, `
		WITH RECURSIVE up AS (
			SELECT parent_id AS id, 1 AS depth FROM folders WHERE id = $1 AND parent_id IS NOT NULL
			UNION ALL
			SELECT f.parent_id, up.depth + 1 FROM folders f JOIN up ON f.id = up.id WHERE f.parent_id IS NOT NULL
		)
		SELECT DISTINCT ON (g.user_id, g.group_id) `+grantColumns+`
		FROM folder_grants g JOIN up ON up.id = g.folder_id JOIN folders f ON f.id = g.folder_id
		ORDER BY g.user_id, g.group_id, g.level DESC, up.depth`, folderID)
	if err != nil {
		return nil, err
	}
	raw, err := collectRaw(rows)
	if err != nil {
		return nil, err
	}
	list, err := named(ctx, q, raw)
	if err != nil {
		return nil, err
	}
	sortGrants(list)
	return list, nil
}

// SetGrants replaces the grants on a folder, keeping the date and sharer of
// those that stay, so Shared with me keeps its order. New grants record by as
// who shared them.
func SetGrants(ctx context.Context, tx pgx.Tx, folderID, by string, grants []Grant) error {
	var userIDs, groupIDs []string
	for _, g := range grants {
		if g.UserID != "" {
			userIDs = append(userIDs, g.UserID)
		} else {
			groupIDs = append(groupIDs, g.GroupID)
		}
	}
	found, err := principals(ctx, tx, userIDs, groupIDs)
	if err != nil {
		return err
	}
	if len(found) != len(grants) {
		return ErrUnknownPrincipal
	}
	return replaceGrants(ctx, tx, tables{"folders", "folder_grants", "folder_id"}, folderID, by, userIDs, groupIDs, grants)
}

// replaceGrants deletes the grants on something that aren't in the list, and
// adds or changes the rest. Those that stay keep their date and sharer.
func replaceGrants(ctx context.Context, tx pgx.Tx, t tables, id, by string, userIDs, groupIDs []string, grants []Grant) error {
	if _, err := tx.Exec(ctx, `
		DELETE FROM `+t.grants+` WHERE `+t.column+` = $1
			AND coalesce(user_id::text, '') <> ALL($2::text[]) AND coalesce(group_id::text, '') <> ALL($3::text[])`,
		id, nonEmpty(userIDs), nonEmpty(groupIDs)); err != nil {
		return err
	}
	for _, g := range grants {
		target := `(` + t.column + `, user_id) WHERE user_id IS NOT NULL`
		if g.GroupID != "" {
			target = `(` + t.column + `, group_id) WHERE group_id IS NOT NULL`
		}
		_, err := tx.Exec(ctx, `
			INSERT INTO `+t.grants+` (`+t.column+`, user_id, group_id, level, granted_by)
			VALUES ($1, nullif($2, '')::uuid, nullif($3, '')::uuid, $4, $5)
			ON CONFLICT `+target+` DO UPDATE SET level = excluded.level`,
			id, g.UserID, g.GroupID, g.Level, by)
		if err != nil {
			return err
		}
	}
	return nil
}

// GrantUser gives a user a level on a folder, keeping any higher one they
// have. It's their own, as the folder's creator, so it records them as who
// shared it, which keeps it out of their Shared with me.
func GrantUser(ctx context.Context, tx pgx.Tx, folderID, userID string, level Level) error {
	_, err := tx.Exec(ctx, `
		INSERT INTO folder_grants (folder_id, user_id, level, granted_by) VALUES ($1, $2, $3, $2)
		ON CONFLICT (folder_id, user_id) WHERE user_id IS NOT NULL DO UPDATE SET level = greatest(folder_grants.level, excluded.level)`,
		folderID, userID, level)
	return err
}

// Holders returns, for each principal, the highest level granted directly on
// the folders in own, or on the folders in path or any folder above them.
func Holders(ctx context.Context, q Querier, own, path []string) (map[string]Grant, error) {
	rows, err := q.Query(ctx, `
		WITH RECURSIVE up AS (
			SELECT id, parent_id FROM folders WHERE id = ANY($2::uuid[])
			UNION
			SELECT f.id, f.parent_id FROM folders f JOIN up ON f.id = up.parent_id
		)
		SELECT coalesce(g.user_id::text, ''), coalesce(g.group_id::text, ''), max(g.level), '', ''
		FROM folder_grants g
		WHERE g.folder_id = ANY($1::uuid[]) OR g.folder_id IN (SELECT id FROM up)
		GROUP BY g.user_id, g.group_id`, own, path)
	if err != nil {
		return nil, err
	}
	raw, err := collectRaw(rows)
	if err != nil {
		return nil, err
	}
	list, err := named(ctx, q, raw)
	if err != nil {
		return nil, err
	}
	out := map[string]Grant{}
	for _, g := range list {
		out[g.Key()] = g.Grant
	}
	return out, nil
}

// Owner returns the user whose My Folder a folder is in, if it is in one.
func Owner(ctx context.Context, q Querier, folderID string) (Principal, bool, error) {
	if folderID == "" {
		return Principal{}, false, nil
	}
	var ownerID string
	err := q.QueryRow(ctx, `SELECT coalesce(owner_id::text, '') FROM folders WHERE id = $1`, folderID).Scan(&ownerID)
	if err != nil || ownerID == "" {
		return Principal{}, false, err
	}
	found, err := principals(ctx, q, []string{ownerID}, nil)
	if err != nil {
		return Principal{}, false, err
	}
	p, ok := found["user:"+ownerID]
	return p, ok, nil
}

// Search finds groups, then active users, whose name or email holds query, at
// most limit of each.
func Search(ctx context.Context, q Querier, query string, limit int) ([]Principal, error) {
	pattern := "%" + strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(strings.TrimSpace(query)) + "%"
	var out []Principal
	rows, err := q.Query(ctx, `
		SELECT id::text, name, everyone FROM groups WHERE name ILIKE $1
		ORDER BY everyone DESC, lower(name), id LIMIT $2`, pattern, limit)
	if err != nil {
		return nil, err
	}
	var g Principal
	if _, err := pgx.ForEachRow(rows, []any{&g.GroupID, &g.Name, &g.Everyone}, func() error {
		out = append(out, g)
		return nil
	}); err != nil {
		return nil, err
	}
	rows, err = q.Query(ctx, `
		SELECT id::text, name, email, role FROM users
		WHERE deactivated_at IS NULL AND (name ILIKE $1 OR email ILIKE $1)
		ORDER BY lower(name), lower(email), id LIMIT $2`, pattern, limit)
	if err != nil {
		return nil, err
	}
	var u Principal
	_, err = pgx.ForEachRow(rows, []any{&u.UserID, &u.Name, &u.Email, &u.Role}, func() error {
		out = append(out, u)
		return nil
	})
	return out, err
}
