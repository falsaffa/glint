package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/audit"
)

// SessionDuration is how long a session lasts after signing in.
const SessionDuration = 7 * 24 * time.Hour

var (
	// ErrNoSession means a token is unknown, expired, or signed out.
	ErrNoSession = errors.New("no such session")
	// ErrNotInvited means someone without an account tried to sign in with
	// a provider, without an invitation's link.
	ErrNotInvited = errors.New("not invited")
	// ErrDeactivated means a deactivated user tried to sign in.
	ErrDeactivated = errors.New("deactivated")
	// ErrNotSetUp means someone tried to sign in to a Glint that has no users
	// yet, without its setup link. It counts as not invited.
	ErrNotSetUp = fmt.Errorf("not set up: %w", ErrNotInvited)
	// ErrIdentityTaken means an identity already belongs to someone else.
	ErrIdentityTaken = errors.New("identity belongs to someone else")
)

type User struct {
	ID    string
	Email string
	Name  string
	Role  Role
}

// Identity is what a provider tells us about someone signing in.
type Identity struct {
	// Issuer is the provider's issuer URL.
	Issuer  string
	Subject string
	Email   string
	Name    string
	// EmailVerified is whether the provider says the email is theirs.
	EmailVerified bool
}

// Store keeps users and sessions in the Glint database. Only a hash of each
// session token is stored, so reading the database doesn't grant access.
type Store struct {
	pool *pgxpool.Pool
}

func NewStore(pool *pgxpool.Pool) *Store {
	return &Store{pool: pool}
}

// SignIn returns a token for a new session for someone with an account. A new
// Glint returns ErrNotSetUp, since its first Admin comes from its setup link,
// and someone without an account gets ErrNotInvited: they join with an
// invitation's link. A deactivated user gets ErrDeactivated.
func (s *Store) SignIn(ctx context.Context, id Identity) (string, error) {
	token := newToken()
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lockSignIn(ctx, tx); err != nil {
			return err
		}
		userID, err := signInUser(ctx, tx, id)
		if errors.Is(err, errNoAccount) {
			// Someone the provider added through SCIM signs in with it for the
			// first time.
			if userID, err = claimAdded(ctx, tx, id); err != nil {
				return err
			}
			if userID != "" {
				if err := addIdentity(ctx, tx, userID, id); err != nil {
					return err
				}
				if err := recordLinked(ctx, tx, userID, id, "The first time they signed in"); err != nil {
					return err
				}
				userID, err = signInUser(ctx, tx, id)
			}
		}
		if errors.Is(err, errNoAccount) || (err == nil && userID == "") {
			if setUp, err := isSetUp(ctx, tx); err != nil {
				return err
			} else if !setUp {
				return ErrNotSetUp
			}
			return ErrNotInvited
		}
		if err != nil {
			return err
		}
		name, err := providerName(ctx, tx, id.Issuer)
		if err != nil {
			return err
		}
		return startSession(ctx, tx, userID, token, "With "+name)
	})
	if errors.Is(err, ErrNotInvited) || errors.Is(err, ErrDeactivated) {
		return "", err
	}
	if err != nil {
		return "", fmt.Errorf("save session: %w", err)
	}
	return token, nil
}

// claimAdded finds the account an identity provider added through SCIM for
// the person signing in with it, who has no identity there yet. It matches the
// provider's externalId for them to their subject, or else their email, but
// only when the provider says the email is verified: otherwise someone who
// could change their own email there could take another person's account. It
// returns "" if there's no such account.
func claimAdded(ctx context.Context, tx pgx.Tx, id Identity) (string, error) {
	const unclaimed = `
		FROM scim_links l
		JOIN identity_providers p ON p.id = l.provider_id
		JOIN users u ON u.id = l.user_id
		WHERE p.issuer = $1 AND l.made_by_scim AND NOT l.removed
		AND NOT EXISTS (SELECT 1 FROM identities i WHERE i.user_id = l.user_id AND i.issuer = p.issuer)`
	var userID string
	err := tx.QueryRow(ctx, `SELECT l.user_id::text`+unclaimed+` AND l.external_id = $2 AND $2 <> ''`, id.Issuer, id.Subject).Scan(&userID)
	if err == nil || !errors.Is(err, pgx.ErrNoRows) {
		return userID, err
	}
	if !id.EmailVerified || id.Email == "" {
		return "", nil
	}
	rows, err := tx.Query(ctx, `SELECT l.user_id::text`+unclaimed+` AND lower(u.email) = lower($2) LIMIT 2`, id.Issuer, id.Email)
	if err != nil {
		return "", err
	}
	found, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil || len(found) != 1 {
		return "", err
	}
	return found[0], nil
}

// newToken makes a random token for a session or a link.
func newToken() string {
	random := make([]byte, 32)
	rand.Read(random)
	return base64.RawURLEncoding.EncodeToString(random)
}

// lockSignIn makes sign-ins wait for each other, so two people setting up a
// new Glint at once can't both become its first Admin, and a link is used
// only once.
func lockSignIn(ctx context.Context, tx pgx.Tx) error {
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('glint.sign_in'))`); err != nil {
		return err
	}
	// Signing in is rare enough to be a good time to clear out old sessions,
	// challenges, and links.
	for _, table := range []string{"sessions", "passkey_challenges", "sign_in_attempts", "sign_in_links"} {
		if _, err := tx.Exec(ctx, `DELETE FROM `+table+` WHERE expires_at <= now()`); err != nil {
			return err
		}
	}
	return nil
}

// startSession saves a new session with token for the user. how says what they
// signed in with, such as "With a passkey".
func startSession(ctx context.Context, tx pgx.Tx, userID, token, how string) error {
	if _, err := tx.Exec(ctx, `UPDATE users SET last_sign_in_at = now() WHERE id = $1`, userID); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `
		INSERT INTO sessions (token_hash, user_id, expires_at)
		VALUES ($1, $2, $3)`,
		hash(token), userID, time.Now().Add(SessionDuration))
	if err != nil {
		return err
	}
	return recordAsUser(ctx, tx, userID, audit.Event{Action: glintv1.AuditAction_AUDIT_ACTION_SIGNED_IN, Detail: how})
}

// errNoAccount means an identity isn't anyone's way in.
var errNoAccount = errors.New("no account")

// signInUser finds the account an identity is a way in for, and updates its
// name and email from the provider. It returns errNoAccount if there's none.
func signInUser(ctx context.Context, tx pgx.Tx, id Identity) (string, error) {
	var (
		userID      string
		deactivated bool
		before      User
	)
	err := tx.QueryRow(ctx, `
		SELECT users.name, users.email FROM identities JOIN users ON users.id = identities.user_id
		WHERE identities.issuer = $1 AND identities.subject = $2`, id.Issuer, id.Subject).Scan(&before.Name, &before.Email)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", errNoAccount
	}
	if err != nil {
		return "", err
	}
	err = tx.QueryRow(ctx, `
		WITH found AS (
			UPDATE identities SET email = $3, last_used_at = now()
			WHERE issuer = $1 AND subject = $2
			RETURNING user_id
		)
		UPDATE users SET email = $3, name = $4, last_sign_in_at = now()
		FROM found WHERE users.id = found.user_id
		RETURNING users.id, users.deactivated_at IS NOT NULL`,
		id.Issuer, id.Subject, id.Email, id.Name,
	).Scan(&userID, &deactivated)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return "", errNoAccount
	case err != nil:
		return "", err
	case deactivated:
		return "", ErrDeactivated
	}
	return userID, recordDetails(ctx, tx, userID, before, id)
}

// recordDetails records that signing in with a provider changed a user's name
// or email, if it did.
func recordDetails(ctx context.Context, tx pgx.Tx, userID string, before User, id Identity) error {
	changes := DetailsChanged(before.Name, before.Email, id.Name, id.Email)
	if len(changes) == 0 {
		return nil
	}
	name, err := providerName(ctx, tx, id.Issuer)
	if err != nil {
		return err
	}
	ctx, u, err := asUser(ctx, tx, userID)
	if err != nil {
		return err
	}
	return audit.Record(ctx, tx, audit.Event{
		Action: glintv1.AuditAction_AUDIT_ACTION_USER_DETAILS_CHANGED,
		Target: audit.Target{Kind: audit.User, ID: userID, Name: actorOf(u).Name}, Detail: "From " + name, Changes: changes,
	})
}

// DetailsChanged says how someone's name and email changed, for the audit log.
func DetailsChanged(name, email, newName, newEmail string) []audit.Change {
	return audit.Changed(
		audit.Change{What: "Name", Before: name, After: newName},
		audit.Change{What: "Email", Before: email, After: newEmail},
	)
}

// AddUser makes an account without an invitation. Tests use it to set up
// users, who can then sign in.
func (s *Store) AddUser(ctx context.Context, id Identity, role Role) (string, error) {
	var userID string
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		var err error
		userID, err = addUser(ctx, tx, id, role)
		return err
	})
	return userID, err
}

func addUser(ctx context.Context, tx pgx.Tx, id Identity, role Role) (string, error) {
	userID, err := addAccount(ctx, tx, "", id.Email, id.Name, role)
	if err != nil {
		return "", err
	}
	if err := addIdentity(ctx, tx, userID, id); err != nil {
		return "", err
	}
	return userID, nil
}

// AddAccount makes a user with no way in yet, within tx. SCIM uses it to add
// the people an identity provider assigns Glint to.
func AddAccount(ctx context.Context, tx pgx.Tx, email, name string, role Role) (string, error) {
	return addAccount(ctx, tx, "", email, name, role)
}

// addAccount makes a user with no way in yet. userID is the ID to give them,
// or "" for a new one.
func addAccount(ctx context.Context, tx pgx.Tx, userID, email, name string, role Role) (string, error) {
	err := tx.QueryRow(ctx, `
		INSERT INTO users (id, email, name, role)
		VALUES (coalesce(nullif($1, '')::uuid, gen_random_uuid()), $2, $3, $4)
		RETURNING id`,
		userID, email, name, role,
	).Scan(&userID)
	if err != nil {
		return "", fmt.Errorf("add user: %w", err)
	}
	// Everyone has a private folder of their own.
	_, err = tx.Exec(ctx, `INSERT INTO folders (name, owner_id, my_folder, created_by) VALUES ('My Folder', $1, true, $1)`, userID)
	if err != nil {
		return "", fmt.Errorf("add My Folder: %w", err)
	}
	return userID, nil
}

// addIdentity makes id a way in for the user. It returns ErrIdentityTaken if
// it's someone else's already.
func addIdentity(ctx context.Context, tx pgx.Tx, userID string, id Identity) error {
	var owner string
	err := tx.QueryRow(ctx, `
		INSERT INTO identities (user_id, issuer, subject, email, last_used_at)
		VALUES ($1, $2, $3, $4, now())
		ON CONFLICT (issuer, subject) DO UPDATE SET email = excluded.email, last_used_at = now()
		RETURNING user_id`,
		userID, id.Issuer, id.Subject, id.Email,
	).Scan(&owner)
	if err != nil {
		return fmt.Errorf("add identity: %w", err)
	}
	if owner != userID {
		return ErrIdentityTaken
	}
	return nil
}

// isSetUp reports whether Glint has a user yet.
func isSetUp(ctx context.Context, tx pgx.Tx) (bool, error) {
	var anyone bool
	err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT FROM users)`).Scan(&anyone)
	return anyone, err
}

// IsSetUp reports whether Glint has its first Admin yet.
func (s *Store) IsSetUp(ctx context.Context) (bool, error) {
	var anyone bool
	err := s.pool.QueryRow(ctx, `SELECT EXISTS (SELECT FROM users)`).Scan(&anyone)
	return anyone, err
}

// UserByToken returns the user a session belongs to, or ErrNoSession.
func (s *Store) UserByToken(ctx context.Context, token string) (User, error) {
	var u User
	err := s.pool.QueryRow(ctx, `
		SELECT users.id, users.email, users.name, users.role
		FROM sessions
		JOIN users ON users.id = sessions.user_id
		WHERE sessions.token_hash = $1 AND sessions.expires_at > now() AND users.deactivated_at IS NULL`,
		hash(token),
	).Scan(&u.ID, &u.Email, &u.Name, &u.Role)
	if errors.Is(err, pgx.ErrNoRows) {
		return User{}, ErrNoSession
	}
	if err != nil {
		return User{}, fmt.Errorf("look up session: %w", err)
	}
	return u, nil
}

// SignOut ends a session.
func (s *Store) SignOut(ctx context.Context, token string) error {
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		var userID string
		err := tx.QueryRow(ctx, `DELETE FROM sessions WHERE token_hash = $1 RETURNING user_id::text`, hash(token)).Scan(&userID)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		return recordAsUser(ctx, tx, userID, audit.Event{Action: glintv1.AuditAction_AUDIT_ACTION_SIGNED_OUT})
	})
	if err != nil {
		return fmt.Errorf("delete session: %w", err)
	}
	return nil
}

func hash(token string) []byte {
	sum := sha256.Sum256([]byte(token))
	return sum[:]
}

// AdoptIssuer gives the identities that name a provider by name its issuer
// URL. Until identities had issuers, users named the provider they signed in
// with, and the migration copied those names.
func (s *Store) AdoptIssuer(ctx context.Context, name, issuer string) error {
	_, err := s.pool.Exec(ctx, `UPDATE identities SET issuer = $2 WHERE issuer = $1`, name, issuer)
	if err != nil {
		return fmt.Errorf("give %s identities their issuer: %w", name, err)
	}
	return nil
}
