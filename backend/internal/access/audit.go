package access

import (
	"context"

	"github.com/jackc/pgx/v5"

	"github.com/falsaffa/glint/backend/internal/audit"
)

// Label is how the audit log writes a level. It's empty for None, as for
// someone who had no access before.
func (l Level) Label() string {
	return [...]string{"", "Viewer", "Editor", "Admin"}[l]
}

// AboutEveryone is who an entry is about when it's about every user.
const AboutEveryone = "everyone"

// RecordSharing records how the grants on something changed, if they did. The
// entry is about everyone whose access that could change: those in a group
// that something was shared with, too.
func RecordSharing(ctx context.Context, tx pgx.Tx, action audit.Action, target audit.Target, before, after []Grant, label func(Level) string) error {
	was := map[string]Level{}
	for _, g := range before {
		was[g.Key()] = g.Level
	}
	var (
		changes          []audit.Change
		about, groupIDs  []string
		kept, changedAny = map[string]bool{}, false
	)
	changed := func(p Principal, from, to Level) {
		if from == to {
			return
		}
		name := p.Name
		if name == "" {
			name = p.Email
		}
		changes = append(changes, audit.Change{What: name, Before: label(from), After: label(to)})
		changedAny = true
		switch {
		case p.Everyone:
			about = append(about, AboutEveryone)
		case p.UserID != "":
			about = append(about, p.UserID)
		default:
			groupIDs = append(groupIDs, p.GroupID)
		}
	}
	for _, g := range after {
		kept[g.Key()] = true
		changed(g.Principal, was[g.Key()], g.Level)
	}
	for _, g := range before {
		if !kept[g.Key()] {
			changed(g.Principal, g.Level, None)
		}
	}
	if !changedAny {
		return nil
	}
	if len(groupIDs) > 0 {
		rows, err := tx.Query(ctx, `SELECT DISTINCT user_id::text FROM group_members WHERE group_id = ANY($1::uuid[])`, groupIDs)
		if err != nil {
			return err
		}
		members, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			return err
		}
		about = append(about, members...)
	}
	return audit.Record(ctx, tx, audit.Event{Action: action, Target: target, About: about, Changes: changes})
}

// itemTarget is a chart or dashboard, for the audit log.
func itemTarget(ctx context.Context, q Querier, kind Kind, id string) (audit.Target, error) {
	t := audit.Target{Kind: audit.TargetKind(kind), ID: id}
	err := q.QueryRow(ctx, `SELECT name FROM `+kind.tables().items+` WHERE id = $1`, id).Scan(&t.Name)
	return t, err
}
