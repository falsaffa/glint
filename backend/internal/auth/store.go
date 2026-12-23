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
)

// SessionDuration is how long a session lasts after signing in.
const SessionDuration = 7 * 24 * time.Hour

var (
	// ErrNoSession means a token is unknown, expired, or signed out.
	ErrNoSession = errors.New("no such session")
	// ErrNotInvited means someone without an account or an invitation tried
	// to sign in.
	ErrNotInvited = errors.New("not invited")
	// ErrNeedsInviteLink means someone who is invited signed in without opening
	// their invitation's link.
	ErrNeedsInviteLink = errors.New("invited, but didn't open the link")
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
	Provider string
	Subject  string
	Email    string
	Name     string
}

// Store keeps users and sessions in the Glint database. Only a hash of each
// session token is stored, so reading the database doesn't grant access.
type Store struct {
	pool *pgxpool.Pool
}

func NewStore(pool *pgxpool.Pool) *Store {
	return &Store{pool: pool}
}

// SignIn is SignInInvited for someone who didn't open an invitation's link.
func (s *Store) SignIn(ctx context.Context, id Identity) (string, error) {
	return s.SignInInvited(ctx, id, "")
}

// SignInInvited returns a token for a new session. Someone signing in for the
// first time gets an account only if they opened the link of an invitation
// that's for them, which is then used up. A new Glint returns ErrNotSetUp,
// since its first Admin comes from its setup link. invitation is that link's token, or "".
// Otherwise it returns ErrNeedsInviteLink if they're invited, and
// ErrNotInvited if not. A deactivated user gets ErrDeactivated.
func (s *Store) SignInInvited(ctx context.Context, id Identity, invitation string) (string, error) {
	token := newToken()
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lockSignIn(ctx, tx); err != nil {
			return err
		}
		userID, err := signInUser(ctx, tx, id, invitation)
		if err != nil {
			return err
		}
		return startSession(ctx, tx, userID, token)
	})
	if errors.Is(err, ErrNotInvited) || errors.Is(err, ErrNeedsInviteLink) || errors.Is(err, ErrDeactivated) {
		return "", err
	}
	if err != nil {
		return "", fmt.Errorf("save session: %w", err)
	}
	return token, nil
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
	for _, table := range []string{"sessions", "passkey_challenges", "sign_in_links"} {
		if _, err := tx.Exec(ctx, `DELETE FROM `+table+` WHERE expires_at <= now()`); err != nil {
			return err
		}
	}
	return nil
}

// startSession saves a new session with token for the user.
func startSession(ctx context.Context, tx pgx.Tx, userID, token string) error {
	if _, err := tx.Exec(ctx, `UPDATE users SET last_sign_in_at = now() WHERE id = $1`, userID); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `
		INSERT INTO sessions (token_hash, user_id, expires_at)
		VALUES ($1, $2, $3)`,
		hash(token), userID, time.Now().Add(SessionDuration))
	return err
}

// signInUser finds or makes the account for someone signing in.
func signInUser(ctx context.Context, tx pgx.Tx, id Identity, invitation string) (string, error) {
	var (
		userID      string
		deactivated bool
	)
	err := tx.QueryRow(ctx, `
		WITH found AS (
			UPDATE identities SET email = $3, last_used_at = now()
			WHERE issuer = $1 AND subject = $2
			RETURNING user_id
		)
		UPDATE users SET email = $3, name = $4, last_sign_in_at = now()
		FROM found WHERE users.id = found.user_id
		RETURNING users.id, users.deactivated_at IS NOT NULL`,
		id.Provider, id.Subject, id.Email, id.Name,
	).Scan(&userID, &deactivated)
	if err == nil {
		if deactivated {
			return "", ErrDeactivated
		}
		return userID, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return "", err
	}

	// A new Glint is set up with a setup link, never by whoever signs in first.
	if setUp, err := isSetUp(ctx, tx); err != nil {
		return "", err
	} else if !setUp {
		return "", ErrNotSetUp
	}

	// It takes both the link and the person it's for. An invitation finds its
	// person by email, which the provider may let people change to any address,
	// so without the link someone else could take it. The link alone could have
	// been passed on.
	var (
		invitationID, name string
		role               Role
		opened             bool
	)
	err = tx.QueryRow(ctx, `
		SELECT id, name, role, token_hash = $3 AS opened FROM invitations
		WHERE provider = $1 AND subject = $2 AND used_at IS NULL AND expires_at > now()
		ORDER BY opened DESC
		LIMIT 1
		FOR UPDATE`,
		id.Provider, id.Subject, hash(invitation),
	).Scan(&invitationID, &name, &role, &opened)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrNotInvited
	}
	if err != nil {
		return "", err
	}
	if !opened {
		return "", ErrNeedsInviteLink
	}
	if id.Name == "" {
		id.Name = name
	}
	userID, err = addUser(ctx, tx, id, role)
	if err != nil {
		return "", err
	}
	_, err = tx.Exec(ctx, `UPDATE invitations SET used_at = now(), used_by = $2 WHERE id = $1`, invitationID, userID)
	if err != nil {
		return "", err
	}
	// They join the groups the invitation names.
	_, err = tx.Exec(ctx, `
		INSERT INTO group_members (group_id, user_id)
		SELECT group_id, $2 FROM invitation_groups WHERE invitation_id = $1
		ON CONFLICT DO NOTHING`, invitationID, userID)
	return userID, err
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
		userID, id.Provider, id.Subject, id.Email,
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
	if _, err := s.pool.Exec(ctx, `DELETE FROM sessions WHERE token_hash = $1`, hash(token)); err != nil {
		return fmt.Errorf("delete session: %w", err)
	}
	return nil
}

func hash(token string) []byte {
	sum := sha256.Sum256([]byte(token))
	return sum[:]
}
