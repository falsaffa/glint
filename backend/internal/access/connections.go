package access

import (
	"context"

	"github.com/jackc/pgx/v5"

	"github.com/falsaffa/glint/backend/internal/auth"
)

// CanQuery says whether a user may query a connection: choose it, read its
// schema, and write and run SQL on it. Admins can query every connection, and
// Viewers none, whatever they're granted. Running saved charts and dashboards
// doesn't need it.
func CanQuery(ctx context.Context, q Querier, user auth.User, connectionID string) (bool, error) {
	switch user.Role {
	case auth.RoleAdmin:
		return true, nil
	case auth.RoleViewer:
		return false, nil
	}
	var ok bool
	err := q.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM connection_grants g WHERE g.connection_id = $2 AND `+holds+`)`,
		user.ID, connectionID).Scan(&ok)
	return ok, err
}

// Queryable returns the connections a user can query, or all true for an Admin.
func Queryable(ctx context.Context, q Querier, user auth.User) (ids map[string]bool, all bool, err error) {
	switch user.Role {
	case auth.RoleAdmin:
		return nil, true, nil
	case auth.RoleViewer:
		return map[string]bool{}, false, nil
	}
	rows, err := q.Query(ctx, `SELECT DISTINCT g.connection_id::text FROM connection_grants g WHERE `+holds, user.ID)
	if err != nil {
		return nil, false, err
	}
	list, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return nil, false, err
	}
	ids = map[string]bool{}
	for _, id := range list {
		ids[id] = true
	}
	return ids, false, nil
}

// ConnectionGrants returns who is granted Can query on a connection.
func ConnectionGrants(ctx context.Context, q Querier, connectionID string) ([]Principal, error) {
	rows, err := q.Query(ctx, `
		SELECT coalesce(user_id::text, ''), coalesce(group_id::text, '')
		FROM connection_grants WHERE connection_id = $1`, connectionID)
	if err != nil {
		return nil, err
	}
	var (
		userIDs, groupIDs, order []string
		userID, groupID          string
	)
	if _, err := pgx.ForEachRow(rows, []any{&userID, &groupID}, func() error {
		if userID != "" {
			userIDs = append(userIDs, userID)
		} else {
			groupIDs = append(groupIDs, groupID)
		}
		order = append(order, Principal{UserID: userID, GroupID: groupID}.Key())
		return nil
	}); err != nil {
		return nil, err
	}
	found, err := principals(ctx, q, userIDs, groupIDs)
	if err != nil {
		return nil, err
	}
	out := make([]Grant, 0, len(order))
	for _, key := range order {
		out = append(out, Grant{Principal: found[key]})
	}
	sortGrants(out)
	list := make([]Principal, len(out))
	for i, g := range out {
		list[i] = g.Principal
	}
	return list, nil
}

// SetConnectionGrants replaces who is granted Can query on a connection.
func SetConnectionGrants(ctx context.Context, tx pgx.Tx, connectionID string, list []Principal) error {
	var userIDs, groupIDs []string
	for _, p := range list {
		if p.UserID != "" {
			userIDs = append(userIDs, p.UserID)
		} else {
			groupIDs = append(groupIDs, p.GroupID)
		}
	}
	found, err := principals(ctx, tx, userIDs, groupIDs)
	if err != nil {
		return err
	}
	if len(found) != len(list) {
		return ErrUnknownPrincipal
	}
	if _, err := tx.Exec(ctx, `DELETE FROM connection_grants WHERE connection_id = $1`, connectionID); err != nil {
		return err
	}
	for _, p := range list {
		if _, err := tx.Exec(ctx, `
			INSERT INTO connection_grants (connection_id, user_id, group_id)
			VALUES ($1, nullif($2, '')::uuid, nullif($3, '')::uuid)`, connectionID, p.UserID, p.GroupID); err != nil {
			return err
		}
	}
	return nil
}
