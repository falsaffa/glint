package settings

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/audit"
	"github.com/falsaffa/glint/backend/internal/notify"
)

// Group is a group of users. Everyone is built in, and every user is in it.
type Group struct {
	ID          string
	Name        string
	Everyone    bool
	MemberCount int
}

const groupColumns = `groups.id, groups.name, groups.everyone,
	CASE WHEN groups.everyone THEN (SELECT count(*) FROM users)
	     ELSE (SELECT count(*) FROM group_members m WHERE m.group_id = groups.id) END`

func scanGroup(row pgx.Row) (Group, error) {
	var g Group
	err := row.Scan(&g.ID, &g.Name, &g.Everyone, &g.MemberCount)
	if errors.Is(err, pgx.ErrNoRows) {
		return Group{}, ErrNotFound
	}
	return g, err
}

// Groups lists Everyone, then the rest by name.
func (s *Store) Groups(ctx context.Context) ([]Group, error) {
	rows, err := s.pool.Query(ctx, `SELECT `+groupColumns+` FROM groups ORDER BY everyone DESC, lower(name), id`)
	if err != nil {
		return nil, fmt.Errorf("list groups: %w", err)
	}
	groups, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Group, error) { return scanGroup(row) })
	if err != nil {
		return nil, fmt.Errorf("list groups: %w", err)
	}
	return groups, nil
}

func (s *Store) Group(ctx context.Context, id string) (Group, error) {
	return scanGroup(s.pool.QueryRow(ctx, `SELECT `+groupColumns+` FROM groups WHERE id = $1`, id))
}

// Members lists a group's members by name. Everyone's are every user.
func (s *Store) Members(ctx context.Context, g Group) ([]Account, error) {
	if g.Everyone {
		return s.Accounts(ctx)
	}
	rows, err := s.pool.Query(ctx, `
		SELECT `+accountColumns+` FROM users
		JOIN group_members m ON m.user_id = users.id AND m.group_id = $1
		ORDER BY lower(users.name), lower(users.email), users.id`, g.ID)
	if err != nil {
		return nil, fmt.Errorf("list members: %w", err)
	}
	members, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Account, error) { return scanAccount(row) })
	if err != nil {
		return nil, fmt.Errorf("list members: %w", err)
	}
	return members, nil
}

func nameTaken(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505"
}

func (s *Store) CreateGroup(ctx context.Context, name string) (Group, error) {
	var id string
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `INSERT INTO groups (name) VALUES ($1) RETURNING id`, name).Scan(&id); err != nil {
			return err
		}
		return audit.Record(ctx, tx, audit.Event{Action: glintv1.AuditAction_AUDIT_ACTION_GROUP_CREATED, Target: groupTarget(id, name)})
	})
	if nameTaken(err) {
		return Group{}, ErrGroupNameTaken
	}
	if err != nil {
		return Group{}, fmt.Errorf("create group: %w", err)
	}
	return s.Group(ctx, id)
}

// changeGroup runs a change on a group other than Everyone, and gives it the
// group's name.
func (s *Store) changeGroup(ctx context.Context, id string, change func(tx pgx.Tx, name string) error) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		var (
			name     string
			everyone bool
		)
		err := tx.QueryRow(ctx, `SELECT name, everyone FROM groups WHERE id = $1 FOR UPDATE`, id).Scan(&name, &everyone)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if everyone {
			return ErrEveryone
		}
		return change(tx, name)
	})
}

func (s *Store) RenameGroup(ctx context.Context, id, name string) (Group, error) {
	err := s.changeGroup(ctx, id, func(tx pgx.Tx, before string) error {
		_, err := tx.Exec(ctx, `UPDATE groups SET name = $2 WHERE id = $1`, id, name)
		if nameTaken(err) {
			return ErrGroupNameTaken
		}
		if err != nil || name == before {
			return err
		}
		return audit.Record(ctx, tx, audit.Event{
			Action: glintv1.AuditAction_AUDIT_ACTION_GROUP_RENAMED, Target: groupTarget(id, name),
			Changes: []audit.Change{{What: "Name", Before: before, After: name}},
		})
	})
	if err != nil {
		return Group{}, err
	}
	return s.Group(ctx, id)
}

// DeleteGroup removes a group, and with it its members and what it was granted.
func (s *Store) DeleteGroup(ctx context.Context, by notify.Actor, id string) error {
	return s.changeGroup(ctx, id, func(tx pgx.Tx, name string) error {
		members, err := people(tx.Query(ctx, personIn+`JOIN group_members m ON m.user_id = users.id WHERE m.group_id = $1`+byName, id))
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM groups WHERE id = $1`, id); err != nil {
			return err
		}
		if err := audit.Record(ctx, tx, audit.Event{
			Action: glintv1.AuditAction_AUDIT_ACTION_GROUP_DELETED, Target: groupTarget(id, name), About: idsOf(members),
			Changes: audit.Changed(audit.Change{What: "Members", Before: audit.Join(names(members))}),
		}); err != nil {
			return err
		}
		return tell(ctx, tx, by, groupDeleted(by, name, members))
	})
}

func (s *Store) AddMembers(ctx context.Context, by notify.Actor, id string, userIDs []string) (Group, error) {
	err := s.changeGroup(ctx, id, func(tx pgx.Tx, name string) error {
		var found int
		if err := tx.QueryRow(ctx, `SELECT count(DISTINCT id) FROM users WHERE id = ANY($1::uuid[])`, userIDs).Scan(&found); err != nil {
			return err
		}
		unique := map[string]bool{}
		for _, u := range userIDs {
			unique[u] = true
		}
		if found != len(unique) {
			return ErrNotFound
		}
		// Only those who weren't in it already.
		added, err := people(tx.Query(ctx, `
			WITH added AS (
				INSERT INTO group_members (group_id, user_id)
				SELECT $1, u FROM unnest($2::uuid[]) u ON CONFLICT DO NOTHING
				RETURNING user_id
			) `+personIn+`JOIN added ON added.user_id = users.id`+byName, id, userIDs))
		if err != nil {
			return err
		}
		if len(added) > 0 {
			if err := audit.Record(ctx, tx, audit.Event{
				Action: glintv1.AuditAction_AUDIT_ACTION_GROUP_MEMBERS_CHANGED, Target: groupTarget(id, name), About: idsOf(added),
				Changes: []audit.Change{{What: "Added", After: audit.Join(names(added))}},
			}); err != nil {
				return err
			}
		}
		return tell(ctx, tx, by, membersAdded(by, GroupRef{ID: id, Name: name}, added))
	})
	if err != nil {
		return Group{}, err
	}
	return s.Group(ctx, id)
}

func (s *Store) RemoveMember(ctx context.Context, by notify.Actor, id, userID string) (Group, error) {
	err := s.changeGroup(ctx, id, func(tx pgx.Tx, name string) error {
		removed, err := people(tx.Query(ctx, `
			WITH removed AS (DELETE FROM group_members WHERE group_id = $1 AND user_id = $2 RETURNING user_id)
			`+personIn+`JOIN removed ON removed.user_id = users.id`, id, userID))
		if err != nil || len(removed) == 0 {
			return err
		}
		if err := audit.Record(ctx, tx, audit.Event{
			Action: glintv1.AuditAction_AUDIT_ACTION_GROUP_MEMBERS_CHANGED, Target: groupTarget(id, name), About: idsOf(removed),
			Changes: []audit.Change{{What: "Removed", Before: audit.Join(names(removed))}},
		}); err != nil {
			return err
		}
		return tell(ctx, tx, by, groupsChanged(by, removed[0], nil, []string{name}))
	})
	if err != nil {
		return Group{}, err
	}
	return s.Group(ctx, id)
}

// SetUserGroups sets the groups a user is in, other than Everyone.
func (s *Store) SetUserGroups(ctx context.Context, by notify.Actor, userID string, groupIDs []string) (Account, error) {
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		before, err := scanAccount(tx.QueryRow(ctx, `SELECT `+accountColumns+` FROM users WHERE id = $1`, userID))
		if err != nil {
			return err
		}
		if err := checkGroups(ctx, tx, groupIDs); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM group_members WHERE user_id = $1`, userID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO group_members (group_id, user_id)
			SELECT g, $1 FROM unnest($2::uuid[]) g ON CONFLICT DO NOTHING`, userID, groupIDs); err != nil {
			return err
		}
		after, err := scanAccount(tx.QueryRow(ctx, `SELECT `+accountColumns+` FROM users WHERE id = $1`, userID))
		if err != nil {
			return err
		}
		if changes := audit.Changed(audit.Change{What: "Groups", Before: groupNames(before.Groups), After: groupNames(after.Groups)}); len(changes) > 0 {
			if err := audit.Record(ctx, tx, audit.Event{
				Action: glintv1.AuditAction_AUDIT_ACTION_USER_GROUPS_CHANGED, Target: userTarget(personOf(before)), Changes: changes,
			}); err != nil {
				return err
			}
		}
		return tell(ctx, tx, by, groupsChanged(by, personOf(before), without(after.Groups, before.Groups), without(before.Groups, after.Groups)))
	})
	if err != nil {
		return Account{}, err
	}
	return scanAccount(s.pool.QueryRow(ctx, `SELECT `+accountColumns+` FROM users WHERE id = $1`, userID))
}
