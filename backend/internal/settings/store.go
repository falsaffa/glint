package settings

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/audit"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/dashboards"
	"github.com/falsaffa/glint/backend/internal/notify"
)

var (
	ErrNotFound = errors.New("not found")
	// ErrLastAdmin means a change would leave Glint without an active Admin.
	ErrLastAdmin = errors.New("last admin")
	// ErrInvited means there's already an open invitation for the email.
	ErrInvited = errors.New("already invited")
	// ErrHasAccount means someone with the email already uses Glint.
	ErrHasAccount = errors.New("already has an account")
	// ErrGroupNameTaken means another group has the name.
	ErrGroupNameTaken = errors.New("group name taken")
	// ErrEveryone means a change to Everyone, which can't be changed.
	ErrEveryone = errors.New("everyone can't be changed")
)

// GroupRef names a group.
type GroupRef struct {
	ID   string
	Name string
}

// Who can create folders at the top level.
const (
	TopLevelEditors = "editors"
	TopLevelAdmins  = "admins"
)

// General is Glint's own settings.
type General struct {
	TopLevelFolders string
	// DashboardCacheMinutes is how long dashboards' results are kept, unless a
	// dashboard has its own time. Zero is not at all.
	DashboardCacheMinutes int32
}

// Account is a user, as admins see them.
type Account struct {
	ID          string
	Name        string
	Email       string
	Role        auth.Role
	LastSignIn  time.Time
	Deactivated bool
	// Groups are those they're in, other than Everyone.
	Groups []GroupRef
	// Their ways in: how many passkeys, and identities at providers.
	Passkeys   int32
	Identities int32
	// IdentityIssuers name the providers of their identities, oldest first.
	IdentityIssuers []string
	// ManagedBy names the identity providers that manage them through SCIM.
	ManagedBy []string
}

// Invitation is an invitation not yet used.
type Invitation struct {
	ID        string
	Name      string
	Email     string
	Role      auth.Role
	CreatedAt time.Time
	ExpiresAt time.Time
	InvitedBy string
	UsedAt    *time.Time
	// Groups are those they join on accepting it.
	Groups []GroupRef
}

// Store keeps settings, accounts, and invitations in the Glint database.
type Store struct {
	pool *pgxpool.Pool
}

func NewStore(pool *pgxpool.Pool) *Store {
	return &Store{pool: pool}
}

func (s *Store) General(ctx context.Context) (General, error) {
	var g General
	err := s.pool.QueryRow(ctx, `SELECT top_level_folders, dashboard_cache_minutes FROM settings`).Scan(&g.TopLevelFolders, &g.DashboardCacheMinutes)
	if err != nil {
		return General{}, fmt.Errorf("read settings: %w", err)
	}
	return g, nil
}

// SetGeneral saves the general settings. Nil cacheMinutes stays as it is.
func (s *Store) SetGeneral(ctx context.Context, topLevelFolders string, cacheMinutes *int32) (General, error) {
	g := General{TopLevelFolders: topLevelFolders}
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		var before General
		if err := tx.QueryRow(ctx, `SELECT top_level_folders, dashboard_cache_minutes FROM settings FOR UPDATE`).Scan(&before.TopLevelFolders, &before.DashboardCacheMinutes); err != nil {
			return err
		}
		g.DashboardCacheMinutes = before.DashboardCacheMinutes
		if cacheMinutes != nil {
			g.DashboardCacheMinutes = *cacheMinutes
		}
		if _, err := tx.Exec(ctx, `UPDATE settings SET top_level_folders = $1, dashboard_cache_minutes = $2`, g.TopLevelFolders, g.DashboardCacheMinutes); err != nil {
			return err
		}
		return settingsChanged(ctx, tx, "General", audit.Change{
			What: "Who can create folders at the top level", Before: whoMakesTopLevel[before.TopLevelFolders], After: whoMakesTopLevel[g.TopLevelFolders],
		}, audit.Change{
			What: "Keep dashboards' results", Before: dashboards.CacheLabel(before.DashboardCacheMinutes), After: dashboards.CacheLabel(g.DashboardCacheMinutes),
		})
	})
	if err != nil {
		return General{}, fmt.Errorf("save settings: %w", err)
	}
	return g, nil
}

// accountColumns reads a row of users, with the groups they're in.
const accountColumns = `users.id, users.name, users.email, users.role, users.last_sign_in_at,
	users.deactivated_at IS NOT NULL,
	ARRAY(SELECT g.id::text FROM group_members m JOIN groups g ON g.id = m.group_id
		WHERE m.user_id = users.id ORDER BY lower(g.name), g.id),
	ARRAY(SELECT g.name FROM group_members m JOIN groups g ON g.id = m.group_id
		WHERE m.user_id = users.id ORDER BY lower(g.name), g.id),
	(SELECT count(*) FROM passkeys WHERE passkeys.user_id = users.id),
	(SELECT count(*) FROM identities WHERE identities.user_id = users.id),
	ARRAY(SELECT issuer FROM identities WHERE identities.user_id = users.id ORDER BY created_at, id),
	ARRAY(SELECT p.name FROM scim_links l JOIN identity_providers p ON p.id = l.provider_id
		WHERE l.user_id = users.id AND NOT l.removed ORDER BY p.created_at, p.id)`

func scanAccount(row pgx.Row) (Account, error) {
	var (
		a          Account
		ids, names []string
	)
	err := row.Scan(&a.ID, &a.Name, &a.Email, &a.Role, &a.LastSignIn, &a.Deactivated, &ids, &names, &a.Passkeys, &a.Identities, &a.IdentityIssuers, &a.ManagedBy)
	if errors.Is(err, pgx.ErrNoRows) {
		return Account{}, ErrNotFound
	}
	a.Groups = refs(ids, names)
	return a, err
}

func refs(ids, names []string) []GroupRef {
	out := make([]GroupRef, len(ids))
	for i := range ids {
		out[i] = GroupRef{ID: ids[i], Name: names[i]}
	}
	return out
}

// Accounts lists every user, by name.
// Account returns one user, or ErrNotFound.
func (s *Store) Account(ctx context.Context, id string) (Account, error) {
	return scanAccount(s.pool.QueryRow(ctx, `SELECT `+accountColumns+` FROM users WHERE id = $1`, id))
}

func (s *Store) Accounts(ctx context.Context) ([]Account, error) {
	rows, err := s.pool.Query(ctx, `SELECT `+accountColumns+` FROM users ORDER BY lower(users.name), lower(users.email), users.id`)
	if err != nil {
		return nil, fmt.Errorf("list users: %w", err)
	}
	accounts, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Account, error) { return scanAccount(row) })
	if err != nil {
		return nil, fmt.Errorf("list users: %w", err)
	}
	return accounts, nil
}

// changeAccount changes a user in a transaction that refuses to leave Glint
// without an active Admin. still says whether the user stays an active Admin,
// and event what to tell the admins, given the account before the change, or
// nil if nothing changed.
func (s *Store) changeAccount(ctx context.Context, by notify.Actor, id string, still func(Account) bool, event func(before Account) *notify.Event, change string, args ...any) (Account, error) {
	var out Account
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		// Changes take turns, so two at once can't each count on the other's
		// Admin. Locking the admins' rows instead could have two changes wait
		// for each other.
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('glint.accounts'))`); err != nil {
			return err
		}
		rows, err := tx.Query(ctx, `SELECT id FROM users WHERE role = 'admin' AND deactivated_at IS NULL`)
		if err != nil {
			return err
		}
		admins, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			return err
		}
		// NO KEY still lets others save notifications and groups for them.
		current, err := scanAccount(tx.QueryRow(ctx, `SELECT `+accountColumns+` FROM users WHERE id = $1 FOR NO KEY UPDATE`, id))
		if err != nil {
			return err
		}
		if len(admins) == 1 && admins[0] == id && !still(current) {
			return ErrLastAdmin
		}
		out, err = scanAccount(tx.QueryRow(ctx, change+` WHERE id = $1 RETURNING `+accountColumns, append([]any{id}, args...)...))
		if err != nil {
			return err
		}
		if err := recordAccount(ctx, tx, current, out); err != nil {
			return err
		}
		if e := event(current); e != nil {
			return notify.Admins(ctx, tx, by, *e)
		}
		return nil
	})
	return out, err
}

// SetRole changes a user's role. It applies to their next request.
func (s *Store) SetRole(ctx context.Context, by notify.Actor, id string, role auth.Role) (Account, error) {
	return s.changeAccount(ctx, by, id, func(Account) bool { return role == auth.RoleAdmin },
		func(before Account) *notify.Event { return roleChanged(by, before, role) },
		`UPDATE users SET role = $2`, role)
}

// Deactivate signs a user out everywhere and refuses their next sign-in.
func (s *Store) Deactivate(ctx context.Context, by notify.Actor, id string) (Account, error) {
	account, err := s.changeAccount(ctx, by, id, func(Account) bool { return false },
		func(before Account) *notify.Event { return deactivated(by, before) },
		`UPDATE users SET deactivated_at = coalesce(deactivated_at, now())`)
	if err != nil {
		return Account{}, err
	}
	// Sessions of a deactivated user don't work anyway; this clears them out.
	if _, err := s.pool.Exec(ctx, `DELETE FROM sessions WHERE user_id = $1`, id); err != nil {
		return Account{}, fmt.Errorf("end sessions: %w", err)
	}
	return account, nil
}

// Reactivate lets a user sign in again. Once they're active, SCIM no longer
// counts them as deactivated by it.
func (s *Store) Reactivate(ctx context.Context, by notify.Actor, id string) (Account, error) {
	if _, err := s.pool.Exec(ctx, `UPDATE scim_links SET deactivated_by_scim = false WHERE user_id = $1`, id); err != nil {
		return Account{}, fmt.Errorf("clear SCIM deactivation: %w", err)
	}
	// It adds an active user, so any active Admin there was remains.
	return s.changeAccount(ctx, by, id, func(Account) bool { return true },
		func(before Account) *notify.Event { return reactivated(by, before) },
		`UPDATE users SET deactivated_at = NULL`)
}

// HasAccount reports whether someone uses Glint with this email.
func (s *Store) HasAccount(ctx context.Context, email string) (bool, error) {
	var found bool
	err := s.pool.QueryRow(ctx, `SELECT EXISTS (SELECT FROM users WHERE lower(email) = lower($1))`, email).Scan(&found)
	return found, err
}

// IsInvited reports whether there's an open invitation for the email.
func (s *Store) IsInvited(ctx context.Context, email string) (bool, error) {
	var found bool
	err := s.pool.QueryRow(ctx, `SELECT EXISTS (SELECT FROM invitations WHERE lower(email) = lower($1) AND used_at IS NULL)`, email).Scan(&found)
	return found, err
}

const invitationColumns = `
	invitations.id, invitations.name, invitations.email, invitations.role, invitations.created_at, invitations.expires_at,
	coalesce(inviter.name, ''), invitations.used_at,
	ARRAY(SELECT g.id::text FROM invitation_groups ig JOIN groups g ON g.id = ig.group_id
		WHERE ig.invitation_id = invitations.id ORDER BY lower(g.name), g.id),
	ARRAY(SELECT g.name FROM invitation_groups ig JOIN groups g ON g.id = ig.group_id
		WHERE ig.invitation_id = invitations.id ORDER BY lower(g.name), g.id)`

const invitationFrom = ` FROM invitations LEFT JOIN users inviter ON inviter.id = invitations.invited_by`

func scanInvitation(row pgx.Row) (Invitation, error) {
	var (
		i          Invitation
		ids, names []string
	)
	err := row.Scan(&i.ID, &i.Name, &i.Email, &i.Role,
		&i.CreatedAt, &i.ExpiresAt, &i.InvitedBy, &i.UsedAt, &ids, &names)
	if errors.Is(err, pgx.ErrNoRows) {
		return Invitation{}, ErrNotFound
	}
	i.Groups = refs(ids, names)
	return i, err
}

// Invitations lists those not yet used, newest first, including expired ones.
func (s *Store) Invitations(ctx context.Context) ([]Invitation, error) {
	rows, err := s.pool.Query(ctx, `SELECT `+invitationColumns+invitationFrom+`
		WHERE invitations.used_at IS NULL ORDER BY invitations.created_at DESC, invitations.id`)
	if err != nil {
		return nil, fmt.Errorf("list invitations: %w", err)
	}
	invitations, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Invitation, error) { return scanInvitation(row) })
	if err != nil {
		return nil, fmt.Errorf("list invitations: %w", err)
	}
	return invitations, nil
}

// Invitation returns an open invitation.
func (s *Store) Invitation(ctx context.Context, id string) (Invitation, error) {
	return openInvitation(ctx, s.pool, id)
}

func openInvitation(ctx context.Context, db interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}, id string) (Invitation, error) {
	return scanInvitation(db.QueryRow(ctx, `SELECT `+invitationColumns+invitationFrom+`
		WHERE invitations.id = $1 AND invitations.used_at IS NULL`, id))
}

// CreateInvitation saves an invitation, whose link lasts until expires.
func (s *Store) CreateInvitation(ctx context.Context, i Invitation, groupIDs []string, invitedBy string, tokenHash []byte, expires time.Time) (Invitation, error) {
	var out Invitation
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		var id string
		err := tx.QueryRow(ctx, `
			INSERT INTO invitations (name, email, role, token_hash, expires_at, invited_by)
			VALUES ($1, $2, $3, $4, $5, $6)
			RETURNING id`,
			i.Name, i.Email, i.Role, tokenHash, expires, invitedBy,
		).Scan(&id)
		if err != nil {
			return err
		}
		if err := setInvitationGroups(ctx, tx, id, groupIDs); err != nil {
			return err
		}
		if out, err = openInvitation(ctx, tx, id); err != nil {
			return err
		}
		return recordInvitation(ctx, tx, glintv1.AuditAction_AUDIT_ACTION_INVITATION_CREATED, out, audit.Changed(
			audit.Change{What: "Role", After: out.Role.Label()},
			audit.Change{What: "Groups", After: groupNames(out.Groups)},
		)...)
	})
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		return Invitation{}, ErrInvited
	}
	if err != nil {
		return Invitation{}, fmt.Errorf("save invitation: %w", err)
	}
	return out, nil
}

// UpdateInvitation changes the role and groups an open invitation gives.
func (s *Store) UpdateInvitation(ctx context.Context, id string, role auth.Role, groupIDs []string) (Invitation, error) {
	var out Invitation
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		before, err := openInvitation(ctx, tx, id)
		if err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `UPDATE invitations SET role = $2 WHERE id = $1 AND used_at IS NULL`, id, role)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFound
		}
		if err := setInvitationGroups(ctx, tx, id, groupIDs); err != nil {
			return err
		}
		if out, err = openInvitation(ctx, tx, id); err != nil {
			return err
		}
		changes := audit.Changed(
			audit.Change{What: "Role", Before: before.Role.Label(), After: out.Role.Label()},
			audit.Change{What: "Groups", Before: groupNames(before.Groups), After: groupNames(out.Groups)},
		)
		if len(changes) == 0 {
			return nil
		}
		return recordInvitation(ctx, tx, glintv1.AuditAction_AUDIT_ACTION_INVITATION_CHANGED, out, changes...)
	})
	return out, err
}

func setInvitationGroups(ctx context.Context, tx pgx.Tx, id string, groupIDs []string) error {
	if err := checkGroups(ctx, tx, groupIDs); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM invitation_groups WHERE invitation_id = $1`, id); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `
		INSERT INTO invitation_groups (invitation_id, group_id)
		SELECT $1, g FROM unnest($2::uuid[]) g ON CONFLICT DO NOTHING`, id, groupIDs)
	return err
}

// checkGroups makes sure each group exists and isn't Everyone, whose
// membership isn't stored.
func checkGroups(ctx context.Context, tx pgx.Tx, groupIDs []string) error {
	var found int
	err := tx.QueryRow(ctx, `
		SELECT count(*) FROM groups WHERE id = ANY($1::uuid[]) AND NOT everyone`, groupIDs).Scan(&found)
	if err != nil {
		return err
	}
	unique := map[string]bool{}
	for _, id := range groupIDs {
		unique[id] = true
	}
	if found != len(unique) {
		return ErrNotFound
	}
	return nil
}

// RenewInvitation gives an open invitation a new link, and the old one stops
// working. why is what the audit log calls it.
func (s *Store) RenewInvitation(ctx context.Context, id string, tokenHash []byte, expires time.Time, why audit.Action) (Invitation, error) {
	var out Invitation
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE invitations SET token_hash = $2, expires_at = $3 WHERE id = $1 AND used_at IS NULL`, id, tokenHash, expires)
		if err != nil {
			return fmt.Errorf("renew invitation: %w", err)
		}
		if out, err = openInvitation(ctx, tx, id); err != nil {
			return err
		}
		return recordInvitation(ctx, tx, why, out)
	})
	return out, err
}

// DeleteInvitation removes an open invitation.
func (s *Store) DeleteInvitation(ctx context.Context, id string) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		gone, err := openInvitation(ctx, tx, id)
		if err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `DELETE FROM invitations WHERE id = $1 AND used_at IS NULL`, id)
		if err != nil {
			return fmt.Errorf("delete invitation: %w", err)
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFound
		}
		return recordInvitation(ctx, tx, glintv1.AuditAction_AUDIT_ACTION_INVITATION_REVOKED, gone)
	})
}
