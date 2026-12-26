// Package audit records who did what in Glint. What it saves shows in
// Settings › Audit log, which package auditlog serves. See
// docs/specs/20261225123243-audit-log.md.
//
// Whatever changes something calls Record in the transaction that does it, so
// neither is saved without the other. Opening content and running queries
// happen far more often and must stay fast, so they only leave a note with a
// Writer, which saves it a moment later.
package audit

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
)

// Actions, by the names the API gives them. The database keeps the same names.
type Action = glintv1.AuditAction

// kinds says which filter on the page each action comes under. A test fails
// for an action that isn't here.
var kinds = map[Action]glintv1.AuditKind{
	glintv1.AuditAction_AUDIT_ACTION_SIGNED_IN:            glintv1.AuditKind_AUDIT_KIND_SIGN_IN,
	glintv1.AuditAction_AUDIT_ACTION_SIGNED_OUT:           glintv1.AuditKind_AUDIT_KIND_SIGN_IN,
	glintv1.AuditAction_AUDIT_ACTION_SIGN_IN_REFUSED:      glintv1.AuditKind_AUDIT_KIND_SIGN_IN,
	glintv1.AuditAction_AUDIT_ACTION_PASSKEY_ADDED:        glintv1.AuditKind_AUDIT_KIND_SIGN_IN,
	glintv1.AuditAction_AUDIT_ACTION_PASSKEY_REMOVED:      glintv1.AuditKind_AUDIT_KIND_SIGN_IN,
	glintv1.AuditAction_AUDIT_ACTION_IDENTITY_LINKED:      glintv1.AuditKind_AUDIT_KIND_SIGN_IN,
	glintv1.AuditAction_AUDIT_ACTION_IDENTITY_UNLINKED:    glintv1.AuditKind_AUDIT_KIND_SIGN_IN,
	glintv1.AuditAction_AUDIT_ACTION_SIGN_IN_LINK_CREATED: glintv1.AuditKind_AUDIT_KIND_SIGN_IN,
	glintv1.AuditAction_AUDIT_ACTION_SETUP_LINK_CREATED:   glintv1.AuditKind_AUDIT_KIND_SIGN_IN,

	glintv1.AuditAction_AUDIT_ACTION_USER_JOINED:             glintv1.AuditKind_AUDIT_KIND_PEOPLE,
	glintv1.AuditAction_AUDIT_ACTION_USER_ADDED:              glintv1.AuditKind_AUDIT_KIND_PEOPLE,
	glintv1.AuditAction_AUDIT_ACTION_USER_ROLE_CHANGED:       glintv1.AuditKind_AUDIT_KIND_PEOPLE,
	glintv1.AuditAction_AUDIT_ACTION_USER_GROUPS_CHANGED:     glintv1.AuditKind_AUDIT_KIND_PEOPLE,
	glintv1.AuditAction_AUDIT_ACTION_USER_DETAILS_CHANGED:    glintv1.AuditKind_AUDIT_KIND_PEOPLE,
	glintv1.AuditAction_AUDIT_ACTION_USER_DEACTIVATED:        glintv1.AuditKind_AUDIT_KIND_PEOPLE,
	glintv1.AuditAction_AUDIT_ACTION_USER_REACTIVATED:        glintv1.AuditKind_AUDIT_KIND_PEOPLE,
	glintv1.AuditAction_AUDIT_ACTION_USER_MANAGED:            glintv1.AuditKind_AUDIT_KIND_PEOPLE,
	glintv1.AuditAction_AUDIT_ACTION_USER_UNMANAGED:          glintv1.AuditKind_AUDIT_KIND_PEOPLE,
	glintv1.AuditAction_AUDIT_ACTION_INVITATION_CREATED:      glintv1.AuditKind_AUDIT_KIND_PEOPLE,
	glintv1.AuditAction_AUDIT_ACTION_INVITATION_CHANGED:      glintv1.AuditKind_AUDIT_KIND_PEOPLE,
	glintv1.AuditAction_AUDIT_ACTION_INVITATION_RESENT:       glintv1.AuditKind_AUDIT_KIND_PEOPLE,
	glintv1.AuditAction_AUDIT_ACTION_INVITATION_LINK_CREATED: glintv1.AuditKind_AUDIT_KIND_PEOPLE,
	glintv1.AuditAction_AUDIT_ACTION_INVITATION_REVOKED:      glintv1.AuditKind_AUDIT_KIND_PEOPLE,
	glintv1.AuditAction_AUDIT_ACTION_GROUP_CREATED:           glintv1.AuditKind_AUDIT_KIND_PEOPLE,
	glintv1.AuditAction_AUDIT_ACTION_GROUP_RENAMED:           glintv1.AuditKind_AUDIT_KIND_PEOPLE,
	glintv1.AuditAction_AUDIT_ACTION_GROUP_DELETED:           glintv1.AuditKind_AUDIT_KIND_PEOPLE,
	glintv1.AuditAction_AUDIT_ACTION_GROUP_MEMBERS_CHANGED:   glintv1.AuditKind_AUDIT_KIND_PEOPLE,

	glintv1.AuditAction_AUDIT_ACTION_CONTENT_CREATED:  glintv1.AuditKind_AUDIT_KIND_CONTENT,
	glintv1.AuditAction_AUDIT_ACTION_CONTENT_CHANGED:  glintv1.AuditKind_AUDIT_KIND_CONTENT,
	glintv1.AuditAction_AUDIT_ACTION_CONTENT_RENAMED:  glintv1.AuditKind_AUDIT_KIND_CONTENT,
	glintv1.AuditAction_AUDIT_ACTION_CONTENT_MOVED:    glintv1.AuditKind_AUDIT_KIND_CONTENT,
	glintv1.AuditAction_AUDIT_ACTION_CONTENT_DELETED:  glintv1.AuditKind_AUDIT_KIND_CONTENT,
	glintv1.AuditAction_AUDIT_ACTION_CONTENT_ARCHIVED: glintv1.AuditKind_AUDIT_KIND_CONTENT,
	glintv1.AuditAction_AUDIT_ACTION_CONTENT_RESTORED: glintv1.AuditKind_AUDIT_KIND_CONTENT,
	glintv1.AuditAction_AUDIT_ACTION_CONTENT_OPENED:   glintv1.AuditKind_AUDIT_KIND_OPENED,
	glintv1.AuditAction_AUDIT_ACTION_CONTENT_SHARED:   glintv1.AuditKind_AUDIT_KIND_SHARING,

	glintv1.AuditAction_AUDIT_ACTION_CONTEXT_SUGGESTED:            glintv1.AuditKind_AUDIT_KIND_CONTENT,
	glintv1.AuditAction_AUDIT_ACTION_CONTEXT_SUGGESTION_DECLINED:  glintv1.AuditKind_AUDIT_KIND_CONTENT,
	glintv1.AuditAction_AUDIT_ACTION_CONTEXT_SUGGESTION_WITHDRAWN: glintv1.AuditKind_AUDIT_KIND_CONTENT,

	glintv1.AuditAction_AUDIT_ACTION_CONNECTION_CREATED: glintv1.AuditKind_AUDIT_KIND_CONNECTIONS,
	glintv1.AuditAction_AUDIT_ACTION_CONNECTION_CHANGED: glintv1.AuditKind_AUDIT_KIND_CONNECTIONS,
	glintv1.AuditAction_AUDIT_ACTION_CONNECTION_DELETED: glintv1.AuditKind_AUDIT_KIND_CONNECTIONS,
	glintv1.AuditAction_AUDIT_ACTION_CONNECTION_SYNCED:  glintv1.AuditKind_AUDIT_KIND_CONNECTIONS,
	glintv1.AuditAction_AUDIT_ACTION_CONNECTION_SHARED:  glintv1.AuditKind_AUDIT_KIND_SHARING,

	glintv1.AuditAction_AUDIT_ACTION_APP_CONNECTED:    glintv1.AuditKind_AUDIT_KIND_APPS,
	glintv1.AuditAction_AUDIT_ACTION_APP_DISCONNECTED: glintv1.AuditKind_AUDIT_KIND_APPS,

	glintv1.AuditAction_AUDIT_ACTION_SETTINGS_CHANGED:   glintv1.AuditKind_AUDIT_KIND_SETTINGS,
	glintv1.AuditAction_AUDIT_ACTION_PROVIDER_CREATED:   glintv1.AuditKind_AUDIT_KIND_SETTINGS,
	glintv1.AuditAction_AUDIT_ACTION_PROVIDER_CHANGED:   glintv1.AuditKind_AUDIT_KIND_SETTINGS,
	glintv1.AuditAction_AUDIT_ACTION_PROVIDER_DELETED:   glintv1.AuditKind_AUDIT_KIND_SETTINGS,
	glintv1.AuditAction_AUDIT_ACTION_SCIM_TOKEN_CREATED: glintv1.AuditKind_AUDIT_KIND_SETTINGS,
	glintv1.AuditAction_AUDIT_ACTION_SCIM_CHANGED:       glintv1.AuditKind_AUDIT_KIND_SETTINGS,
	glintv1.AuditAction_AUDIT_ACTION_SCIM_TURNED_OFF:    glintv1.AuditKind_AUDIT_KIND_SETTINGS,
	glintv1.AuditAction_AUDIT_ACTION_AUDIT_TURNED_ON:    glintv1.AuditKind_AUDIT_KIND_SETTINGS,
	glintv1.AuditAction_AUDIT_ACTION_AUDIT_TURNED_OFF:   glintv1.AuditKind_AUDIT_KIND_SETTINGS,
	glintv1.AuditAction_AUDIT_ACTION_AUDIT_CHANGED:      glintv1.AuditKind_AUDIT_KIND_SETTINGS,

	glintv1.AuditAction_AUDIT_ACTION_QUERY_RUN:     glintv1.AuditKind_AUDIT_KIND_QUERIES,
	glintv1.AuditAction_AUDIT_ACTION_VALUES_LISTED: glintv1.AuditKind_AUDIT_KIND_QUERIES,
}

// Name is how the database spells one of the API's enum values, such as
// signed_in for AUDIT_ACTION_SIGNED_IN.
func Name(value interface{ String() string }, prefix string) string {
	return strings.ToLower(strings.TrimPrefix(value.String(), prefix))
}

const (
	actionPrefix = "AUDIT_ACTION_"
	kindPrefix   = "AUDIT_KIND_"
)

// ActionName is how the database spells an action.
func ActionName(a Action) string { return Name(a, actionPrefix) }

// KindName is how the database spells a kind.
func KindName(k glintv1.AuditKind) string { return Name(k, kindPrefix) }

// TargetKind is what kind of thing an entry is about.
type TargetKind string

const (
	User       TargetKind = "user"
	Invitation TargetKind = "invitation"
	Group      TargetKind = "group"
	Chart      TargetKind = "chart"
	Dashboard  TargetKind = "dashboard"
	Document   TargetKind = "document"
	Folder     TargetKind = "folder"
	Connection TargetKind = "connection"
	App        TargetKind = "app"
	Provider   TargetKind = "identity_provider"
	Settings   TargetKind = "settings"
	// Context is an entry in the organization's context.
	Context TargetKind = "context"
)

// Target is what an entry is about, named as it is now.
type Target struct {
	Kind TargetKind
	ID   string
	Name string
}

// Change is one thing that changed, as the page shows it. Before is empty for
// something added, and After for something taken away.
type Change struct {
	What   string `json:"what"`
	Before string `json:"before,omitempty"`
	After  string `json:"after,omitempty"`
}

// Event is something that happened. Who did it, and from where, come from the
// context.
type Event struct {
	Action Action
	Target Target
	// About has the IDs of users it's about, other than whoever did it, such
	// as those something was shared with. A target that's a user is added.
	About []string
	// Detail says more in a few words, such as "With a passkey".
	Detail  string
	Changes []Change
	// ago is how long before this transaction it happened. The database works
	// out when that was, so entries are in order by its clock alone.
	ago time.Duration
}

// Changed lists what differs, and leaves out what doesn't.
func Changed(all ...Change) []Change {
	return slices.DeleteFunc(all, func(c Change) bool { return c.Before == c.After })
}

// Execer is a transaction.
type Execer interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
}

// columns are what values fills in.
const columns = `kind, action, actor_kind, actor_id, actor_name, actor_email, app, target_kind, target_id, target_name,
	about, detail, changes, ip, browser, created_at`

// agoAt is where values has how long ago it was.
const agoAt = 15

const placeholders = `$1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::text[], $12, $13::jsonb, $14, $15, now() - $16::bigint * interval '1 microsecond'`

func values(ctx context.Context, e Event) ([]any, error) {
	kind, ok := kinds[e.Action]
	if !ok {
		return nil, fmt.Errorf("audit: %v has no kind", e.Action)
	}
	about := slices.Clone(e.About)
	if e.Target.Kind == User && e.Target.ID != "" && !slices.Contains(about, e.Target.ID) {
		about = append(about, e.Target.ID)
	}
	if about == nil {
		about = []string{}
	}
	changes := e.Changes
	if changes == nil {
		changes = []Change{}
	}
	data, err := json.Marshal(changes)
	if err != nil {
		return nil, err
	}
	o := originOf(ctx)
	return []any{
		KindName(kind), ActionName(e.Action), string(o.Actor.Kind), o.Actor.ID, o.Actor.Name, o.Actor.Email, o.App,
		string(e.Target.Kind), e.Target.ID, e.Target.Name, about, e.Detail, string(data), o.IP, o.Browser, e.ago.Microseconds(),
	}, nil
}

// Record adds an entry, unless an admin turned the audit log off. Call it in
// the transaction that makes the change, after making it.
func Record(ctx context.Context, tx Execer, e Event) error {
	args, err := values(ctx, e)
	if err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO audit_events (`+columns+`) SELECT `+placeholders+` FROM settings WHERE audit_enabled`, args...); err != nil {
		return fmt.Errorf("record in the audit log: %w", err)
	}
	return nil
}

// recently finds the same entry within the last hour: the same person, app,
// and address, doing the same thing.
const recently = `EXISTS (
	SELECT FROM audit_events WHERE action = $1 AND target_id = $2 AND created_at > now() - interval '1 hour'
		AND target_kind = $3 AND actor_id = $4 AND actor_email = $5 AND app = $6 AND ip = $7)`

// RecordHourly is Record for what happens over and over, such as opening a
// dashboard, which a Writer calls it for. The same again within an hour isn't
// recorded.
func RecordHourly(ctx context.Context, tx pgx.Tx, e Event) error {
	o := originOf(ctx)
	args := []any{ActionName(e.Action), e.Target.ID, string(e.Target.Kind), o.Actor.ID, o.Actor.Email, o.App, o.IP}
	needed := func() (needed bool, err error) {
		err = tx.QueryRow(ctx, `SELECT audit_enabled AND NOT `+recently+` FROM settings`, args...).Scan(&needed)
		return needed, err
	}
	// Most of the time it was, so look before waiting for anyone.
	if ok, err := needed(); err != nil || !ok {
		return err
	}
	// Two at once, as when a page asks twice, take turns, so only one records it.
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('glint.audit ' || $1))`,
		strings.Join([]string{ActionName(e.Action), e.Target.ID, o.Actor.ID, o.Actor.Email}, " ")); err != nil {
		return err
	}
	if ok, err := needed(); err != nil || !ok {
		return err
	}
	return Record(ctx, tx, e)
}

// Join names things in a sentence's order, such as "SQL, name, and filters".
func Join(names []string) string {
	switch len(names) {
	case 0:
		return ""
	case 1:
		return names[0]
	case 2:
		return names[0] + " and " + names[1]
	}
	return strings.Join(names[:len(names)-1], ", ") + ", and " + names[len(names)-1]
}
