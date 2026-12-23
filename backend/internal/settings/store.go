package settings

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/falsaffa/glint/backend/internal/auth"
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
}

// Invitation is an invitation not yet used.
type Invitation struct {
	ID       string
	Name     string
	Email    string
	Role     auth.Role
	Provider string
	Subject  string
	// SubjectCreated is true when Glint made the PocketID user.
	SubjectCreated bool
	CreatedAt      time.Time
	ExpiresAt      time.Time
	InvitedBy      string
	UsedAt         *time.Time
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
	err := s.pool.QueryRow(ctx, `SELECT top_level_folders FROM settings`).Scan(&g.TopLevelFolders)
	if err != nil {
		return General{}, fmt.Errorf("read settings: %w", err)
	}
	return g, nil
}

func (s *Store) SetGeneral(ctx context.Context, g General) error {
	if _, err := s.pool.Exec(ctx, `UPDATE settings SET top_level_folders = $1`, g.TopLevelFolders); err != nil {
		return fmt.Errorf("save settings: %w", err)
	}
	return nil
}

// accountColumns reads a row of users, with the groups they're in.
const accountColumns = `users.id, users.name, users.email, users.role, users.last_sign_in_at,
	users.deactivated_at IS NOT NULL,
	ARRAY(SELECT g.id::text FROM group_members m JOIN groups g ON g.id = m.group_id
		WHERE m.user_id = users.id ORDER BY lower(g.name), g.id),
	ARRAY(SELECT g.name FROM group_members m JOIN groups g ON g.id = m.group_id
		WHERE m.user_id = users.id ORDER BY lower(g.name), g.id),
	(SELECT count(*) FROM passkeys WHERE passkeys.user_id = users.id),
	(SELECT count(*) FROM identities WHERE identities.user_id = users.id)`

func scanAccount(row pgx.Row) (Account, error) {
	var (
		a          Account
		ids, names []string
	)
	err := row.Scan(&a.ID, &a.Name, &a.Email, &a.Role, &a.LastSignIn, &a.Deactivated, &ids, &names, &a.Passkeys, &a.Identities)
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
// without an active Admin. still says whether the user stays an active Admin.
func (s *Store) changeAccount(ctx context.Context, id string, still func(Account) bool, change string, args ...any) (Account, error) {
	var out Account
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		// Locking the active admins makes concurrent demotions take turns.
		rows, err := tx.Query(ctx, `SELECT id FROM users WHERE role = 'admin' AND deactivated_at IS NULL ORDER BY id FOR UPDATE`)
		if err != nil {
			return err
		}
		admins, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			return err
		}
		current, err := scanAccount(tx.QueryRow(ctx, `SELECT `+accountColumns+` FROM users WHERE id = $1 FOR UPDATE`, id))
		if err != nil {
			return err
		}
		if len(admins) == 1 && admins[0] == id && !still(current) {
			return ErrLastAdmin
		}
		out, err = scanAccount(tx.QueryRow(ctx, change+` WHERE id = $1 RETURNING `+accountColumns, append([]any{id}, args...)...))
		return err
	})
	return out, err
}

// SetRole changes a user's role. It applies to their next request.
func (s *Store) SetRole(ctx context.Context, id string, role auth.Role) (Account, error) {
	return s.changeAccount(ctx, id, func(Account) bool { return role == auth.RoleAdmin }, `UPDATE users SET role = $2`, role)
}

// Deactivate signs a user out everywhere and refuses their next sign-in.
func (s *Store) Deactivate(ctx context.Context, id string) (Account, error) {
	account, err := s.changeAccount(ctx, id, func(Account) bool { return false }, `UPDATE users SET deactivated_at = coalesce(deactivated_at, now())`)
	if err != nil {
		return Account{}, err
	}
	// Sessions of a deactivated user don't work anyway; this clears them out.
	if _, err := s.pool.Exec(ctx, `DELETE FROM sessions WHERE user_id = $1`, id); err != nil {
		return Account{}, fmt.Errorf("end sessions: %w", err)
	}
	return account, nil
}

func (s *Store) Reactivate(ctx context.Context, id string) (Account, error) {
	return scanAccount(s.pool.QueryRow(ctx, `UPDATE users SET deactivated_at = NULL WHERE id = $1 RETURNING `+accountColumns, id))
}

// HasAccount reports whether someone uses Glint with this email, or with this
// identity.
func (s *Store) HasAccount(ctx context.Context, email, provider, subject string) (bool, error) {
	var found bool
	err := s.pool.QueryRow(ctx, `
		SELECT EXISTS (
			SELECT FROM users WHERE lower(email) = lower($1)
			UNION ALL
			SELECT FROM identities WHERE issuer = $2 AND subject = $3
		)`, email, provider, subject).Scan(&found)
	return found, err
}

// IsInvited reports whether there's an open invitation for the email.
func (s *Store) IsInvited(ctx context.Context, email string) (bool, error) {
	var found bool
	err := s.pool.QueryRow(ctx, `SELECT EXISTS (SELECT FROM invitations WHERE lower(email) = lower($1) AND used_at IS NULL)`, email).Scan(&found)
	return found, err
}

const invitationColumns = `
	invitations.id, invitations.name, invitations.email, invitations.role, invitations.provider,
	invitations.subject, invitations.subject_created, invitations.created_at, invitations.expires_at,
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
	err := row.Scan(&i.ID, &i.Name, &i.Email, &i.Role, &i.Provider, &i.Subject, &i.SubjectCreated,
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
	return scanInvitation(s.pool.QueryRow(ctx, `SELECT `+invitationColumns+invitationFrom+`
		WHERE invitations.id = $1 AND invitations.used_at IS NULL`, id))
}

// InvitationByToken returns the invitation a link's token belongs to, used or not.
func (s *Store) InvitationByToken(ctx context.Context, tokenHash []byte) (Invitation, error) {
	return scanInvitation(s.pool.QueryRow(ctx, `SELECT `+invitationColumns+invitationFrom+`
		WHERE invitations.token_hash = $1`, tokenHash))
}

// CreateInvitation saves an invitation, whose link lasts until expires.
func (s *Store) CreateInvitation(ctx context.Context, i Invitation, groupIDs []string, invitedBy string, tokenHash []byte, expires time.Time) (Invitation, error) {
	var id string
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		err := tx.QueryRow(ctx, `
			INSERT INTO invitations (name, email, role, provider, subject, subject_created, token_hash, expires_at, invited_by)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
			RETURNING id`,
			i.Name, i.Email, i.Role, i.Provider, i.Subject, i.SubjectCreated, tokenHash, expires, invitedBy,
		).Scan(&id)
		if err != nil {
			return err
		}
		return setInvitationGroups(ctx, tx, id, groupIDs)
	})
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		return Invitation{}, ErrInvited
	}
	if err != nil {
		return Invitation{}, fmt.Errorf("save invitation: %w", err)
	}
	return s.Invitation(ctx, id)
}

// UpdateInvitation changes the role and groups an open invitation gives.
func (s *Store) UpdateInvitation(ctx context.Context, id string, role auth.Role, groupIDs []string) (Invitation, error) {
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `UPDATE invitations SET role = $2 WHERE id = $1 AND used_at IS NULL`, id, role)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFound
		}
		return setInvitationGroups(ctx, tx, id, groupIDs)
	})
	if err != nil {
		return Invitation{}, err
	}
	return s.Invitation(ctx, id)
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

// RenewInvitation gives an open invitation a new link, and the old one stops working.
func (s *Store) RenewInvitation(ctx context.Context, id string, tokenHash []byte, expires time.Time) (Invitation, error) {
	tag, err := s.pool.Exec(ctx, `UPDATE invitations SET token_hash = $2, expires_at = $3 WHERE id = $1 AND used_at IS NULL`, id, tokenHash, expires)
	if err != nil {
		return Invitation{}, fmt.Errorf("renew invitation: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return Invitation{}, ErrNotFound
	}
	return s.Invitation(ctx, id)
}

// DeleteInvitation removes an open invitation.
func (s *Store) DeleteInvitation(ctx context.Context, id string) error {
	tag, err := s.pool.Exec(ctx, `DELETE FROM invitations WHERE id = $1 AND used_at IS NULL`, id)
	if err != nil {
		return fmt.Errorf("delete invitation: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

// SubjectInvitedElsewhere reports whether another open invitation names the
// same PocketID user, so revoking one mustn't delete it.
func (s *Store) SubjectInvitedElsewhere(ctx context.Context, i Invitation) (bool, error) {
	var found bool
	err := s.pool.QueryRow(ctx, `
		SELECT EXISTS (
			SELECT FROM invitations WHERE provider = $1 AND subject = $2 AND id <> $3 AND used_at IS NULL
		)`, i.Provider, i.Subject, i.ID).Scan(&found)
	return found, err
}
