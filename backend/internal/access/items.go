package access

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"

	"github.com/falsaffa/glint/backend/internal/auth"
)

// Kind is something that can be shared on its own, apart from its folder.
type Kind string

const (
	Chart     Kind = "chart"
	Dashboard Kind = "dashboard"
)

// ItemMax is the most an item grant gives. There's no Admin on an item.
const ItemMax = Editor

var (
	// ErrAboveOwn means someone tried to give, change, or take away more access
	// to an item than they have themselves.
	ErrAboveOwn = errors.New("grant is above the user's own access")
	// ErrBelowFolder means an item grant is lower than what the item's folder
	// already gives, which applies regardless.
	ErrBelowFolder = errors.New("grant is below what the folder gives")
	// ErrItemLevel means an item grant of Admin, which items don't have.
	ErrItemLevel = errors.New("items grant only Viewer or Editor")
)

// tables are the SQL names for a kind. They're safe to put in SQL.
type tables struct{ items, grants, column string }

func (k Kind) tables() tables {
	switch k {
	case Chart:
		return tables{"charts", "chart_grants", "chart_id"}
	case Dashboard:
		return tables{"dashboards", "dashboard_grants", "dashboard_id"}
	}
	panic("unknown kind of item: " + k)
}

// granted is the best grant on an item to the user, a group they're in, or
// Everyone, before their role caps it.
func granted(ctx context.Context, q Querier, user auth.User, kind Kind, id string) (Level, error) {
	t := kind.tables()
	var level Level
	err := q.QueryRow(ctx, `SELECT coalesce(max(g.level), 0) FROM `+t.grants+` g WHERE g.`+t.column+` = $2 AND `+holds,
		user.ID, id).Scan(&level)
	return level, err
}

// Item returns the user's level on a chart or dashboard in folderID, and on
// that folder. The item's level is the higher of the folder's and the best
// grant on the item itself, capped by their role. It's None if they can't see
// the item at all.
func Item(ctx context.Context, q Querier, user auth.User, kind Kind, id, folderID string) (item, folder Level, err error) {
	if folder, err = Folder(ctx, q, user, folderID); err != nil {
		return None, None, err
	}
	grant, err := granted(ctx, q, user, kind, id)
	if err != nil {
		return None, None, err
	}
	return max(folder, Cap(user.Role, grant)), folder, nil
}

// RequireItem checks that the user has at least need on an item. It returns
// ErrNotFound without access, and ErrDenied with too little.
func RequireItem(ctx context.Context, q Querier, user auth.User, kind Kind, id, folderID string, need Level) (item, folder Level, err error) {
	item, folder, err = Item(ctx, q, user, kind, id, folderID)
	switch {
	case err != nil:
		return None, None, err
	case item == None:
		return None, None, ErrNotFound
	case item < need:
		return item, folder, ErrDenied
	}
	return item, folder, nil
}

// CanOpen checks that the user can open an item, wherever it is. It returns
// ErrNotFound if they can't, or if it doesn't exist.
func CanOpen(ctx context.Context, q Querier, user auth.User, kind Kind, id string) error {
	t := kind.tables()
	var folderID string
	err := q.QueryRow(ctx, `SELECT folder_id::text FROM `+t.items+` WHERE id = $1`, id).Scan(&folderID)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	_, _, err = RequireItem(ctx, q, user, kind, id, folderID, Viewer)
	return err
}

// GrantedItems returns the items of a kind granted to the user, their groups,
// or Everyone, with the level each gives after their role caps it.
func GrantedItems(ctx context.Context, q Querier, user auth.User, kind Kind) (map[string]Level, error) {
	t := kind.tables()
	rows, err := q.Query(ctx, `SELECT g.`+t.column+`::text, max(g.level) FROM `+t.grants+` g WHERE `+holds+` GROUP BY g.`+t.column,
		user.ID)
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

// ItemGrants returns the grants on an item.
func ItemGrants(ctx context.Context, q Querier, kind Kind, id string) ([]Grant, error) {
	t := kind.tables()
	rows, err := q.Query(ctx, `
		SELECT coalesce(g.user_id::text, ''), coalesce(g.group_id::text, ''), g.level, '', ''
		FROM `+t.grants+` g WHERE g.`+t.column+` = $1`, id)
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

// FolderHolders returns who has access to a folder: the highest grant to each
// user and group on it or above it, and the owner of the My Folder it's in, as
// Admin. An empty folderID is the top level, which grants nothing.
func FolderHolders(ctx context.Context, q Querier, folderID string) (map[string]Grant, error) {
	var path []string
	if folderID != "" {
		path = []string{folderID}
	}
	found, err := Holders(ctx, q, nil, path)
	if err != nil {
		return nil, err
	}
	owner, ok, err := Owner(ctx, q, folderID)
	if err != nil {
		return nil, err
	}
	if ok {
		found[owner.Key()] = Grant{Principal: owner, Level: Admin}
	}
	return found, nil
}

// CheckItemGrants checks a change to an item's grants, made by someone whose
// own access to the item is own. They can add, change, or remove only grants
// at or below their own level, capped at ItemMax. A new or changed grant can't
// be below what the folder gives the same user or group. It returns the grants
// to keep, without one to ownerID, the owner of the My Folder the item is in,
// who is its Admin already.
func CheckItemGrants(current, next []Grant, own Level, folder map[string]Grant, ownerID string) ([]Grant, error) {
	own = min(own, ItemMax)
	before := map[string]Level{}
	for _, g := range current {
		before[g.Key()] = g.Level
	}
	after := map[string]Level{}
	var keep []Grant
	for _, g := range next {
		if g.Level < Viewer || g.Level > ItemMax {
			return nil, ErrItemLevel
		}
		if ownerID != "" && g.UserID == ownerID {
			continue
		}
		after[g.Key()] = g.Level
		if g.Level < min(folder[g.Key()].Level, ItemMax) && g.Level != before[g.Key()] {
			return nil, ErrBelowFolder
		}
		keep = append(keep, g)
	}
	changed := func(key string, old, new Level) error {
		if old != new && (old > own || new > own) {
			return ErrAboveOwn
		}
		return nil
	}
	for key, old := range before {
		if err := changed(key, old, after[key]); err != nil {
			return nil, err
		}
	}
	for key, new := range after {
		if err := changed(key, before[key], new); err != nil {
			return nil, err
		}
	}
	return keep, nil
}

// SetItemGrants replaces the grants on an item, keeping the date and sharer of
// those that stay, so Shared with me keeps its order. New grants record by as
// who shared them.
func SetItemGrants(ctx context.Context, tx pgx.Tx, kind Kind, id, by string, grants []Grant) error {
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
	t := kind.tables()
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

// nonEmpty turns nil into an empty list. "<> ALL" of an empty array is true,
// as wanted, but of a nil one, which is sent as null, it's null.
func nonEmpty(ids []string) []string {
	if ids == nil {
		return []string{}
	}
	return ids
}

// Sharing is who an item is shared with, for someone who can open it.
type Sharing struct {
	Grants []Grant
	// FromFolder is who has access through the item's folder, at the level
	// the folder gives them.
	FromFolder []Grant
	// CanGrant is the most the caller can share it as.
	CanGrant Level
}

// ItemSharing returns an item's grants and who has access through its folder,
// for a user whose own access to it is own.
func ItemSharing(ctx context.Context, q Querier, kind Kind, id, folderID string, own Level) (Sharing, error) {
	grants, err := ItemGrants(ctx, q, kind, id)
	if err != nil {
		return Sharing{}, err
	}
	holders, err := FolderHolders(ctx, q, folderID)
	if err != nil {
		return Sharing{}, err
	}
	from := make([]Grant, 0, len(holders))
	for _, g := range holders {
		from = append(from, g)
	}
	sortGrants(from)
	return Sharing{Grants: grants, FromFolder: from, CanGrant: min(own, ItemMax)}, nil
}

// SetItemSharing checks and saves new grants on an item, for user, whose own
// access to it is own.
func SetItemSharing(ctx context.Context, tx pgx.Tx, user auth.User, kind Kind, id, folderID string, own Level, next []Grant) error {
	current, err := ItemGrants(ctx, tx, kind, id)
	if err != nil {
		return err
	}
	holders, err := FolderHolders(ctx, tx, folderID)
	if err != nil {
		return err
	}
	owner, _, err := Owner(ctx, tx, folderID)
	if err != nil {
		return err
	}
	keep, err := CheckItemGrants(current, next, own, holders, owner.UserID)
	if err != nil {
		return err
	}
	return SetItemGrants(ctx, tx, kind, id, user.ID, keep)
}
