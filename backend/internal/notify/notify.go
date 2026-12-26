// Package notify tells people in Glint that something happened. What it saves
// shows under the bell in the header, which package notifications serves. See
// docs/specs/20261223191022-notifications.md.
package notify

import (
	"context"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"
)

// Kind is what a notification is about.
type Kind string

const (
	User      Kind = "user"
	Group     Kind = "group"
	Chart     Kind = "chart"
	Dashboard Kind = "dashboard"
	Folder    Kind = "folder"
	Context   Kind = "context"
	// Suggestion is a change to the organization's context that someone asked for.
	Suggestion Kind = "suggestion"
	// AuditLog opens Settings › Audit log, and never has an ID.
	AuditLog Kind = "audit_log"
	// Email opens Settings › Email, and never has an ID.
	Email Kind = "email"
)

// Target is what clicking a notification opens.
type Target struct {
	Kind Kind
	// ID is empty if it's gone, and then the page that lists its kind opens.
	ID string
}

// Actor is who did something: a user, or an identity provider, which has no ID.
type Actor struct {
	ID   string
	Name string
}

// Event is something that happened.
type Event struct {
	// Title says what, such as "Ada made Ben an Editor".
	Title string
	// ToThem is Title for the user it's about, such as "Ada made you an
	// Admin". Empty tells them as it tells anyone.
	ToThem string
	Detail string
	Target Target
}

// Admins tells every active Admin, other than whoever did it, who knows. Call
// it in the transaction that makes the change, after making it, so that one is
// never saved without the other. Someone who's no longer an Admin can't read
// it later.
func Admins(ctx context.Context, tx pgx.Tx, by Actor, e Event) error {
	return EveryAdmin(ctx, tx, by.ID, e)
}

// EveryAdmin tells every active Admin except one, or nobody if that's empty. It's
// for what the person who did it should hear of too, since something may have
// done it in their name. Call it as Admins.
func EveryAdmin(ctx context.Context, tx pgx.Tx, exceptID string, e Event) error {
	toThem := e.ToThem
	if toThem == "" {
		toThem = e.Title
	}
	_, err := tx.Exec(ctx, `
		INSERT INTO notifications (user_id, for_admins, title, detail, target_kind, target_id)
		SELECT id, true, CASE WHEN $5 = 'user' AND id::text = $6 THEN $3 ELSE $2 END, $4, $5, nullif($6, '')::uuid
		FROM users WHERE role = 'admin' AND deactivated_at IS NULL AND id::text <> $1
		ORDER BY id`,
		exceptID, e.Title, toThem, e.Detail, string(e.Target.Kind), e.Target.ID)
	if err != nil {
		return fmt.Errorf("notify admins: %w", err)
	}
	return nil
}

// One tells one person, unless they did it themselves or are gone. Call it in
// the transaction that makes the change, as with Admins.
func One(ctx context.Context, tx pgx.Tx, by Actor, userID string, e Event) error {
	_, err := tx.Exec(ctx, `
		INSERT INTO notifications (user_id, for_admins, title, detail, target_kind, target_id)
		SELECT id, false, $3, $4, $5, nullif($6, '')::uuid FROM users WHERE id::text = $2 AND id::text <> $1`,
		by.ID, userID, e.Title, e.Detail, string(e.Target.Kind), e.Target.ID)
	if err != nil {
		return fmt.Errorf("notify someone: %w", err)
	}
	return nil
}

// List names things in a sentence's order, such as "Ada, Ben, and 3 others".
func List(names []string) string {
	const most = 3
	if len(names) > most+1 {
		return fmt.Sprintf("%s, and %d others", strings.Join(names[:most], ", "), len(names)-most)
	}
	switch len(names) {
	case 0:
		return ""
	case 1:
		return names[0]
	case 2:
		return names[0] + " and " + names[1]
	}
	last := len(names) - 1
	return strings.Join(names[:last], ", ") + ", and " + names[last]
}
