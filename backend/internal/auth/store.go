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

// ErrNoSession means a token is unknown, expired, or signed out.
var ErrNoSession = errors.New("no such session")

type User struct {
	ID    string
	Email string
	Name  string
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

// SignIn creates or updates the user and returns a token for a new session.
func (s *Store) SignIn(ctx context.Context, id Identity) (string, error) {
	random := make([]byte, 32)
	rand.Read(random)
	token := base64.RawURLEncoding.EncodeToString(random)

	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		// Signing in is rare enough to be a good time to clear out old sessions.
		if _, err := tx.Exec(ctx, `DELETE FROM sessions WHERE expires_at <= now()`); err != nil {
			return err
		}
		var userID string
		err := tx.QueryRow(ctx, `
			INSERT INTO users (provider, subject, email, name)
			VALUES ($1, $2, $3, $4)
			ON CONFLICT (provider, subject) DO UPDATE
			SET email = excluded.email, name = excluded.name, last_sign_in_at = now()
			RETURNING id`,
			id.Provider, id.Subject, id.Email, id.Name,
		).Scan(&userID)
		if err != nil {
			return err
		}
		// Everyone has a private folder of their own.
		_, err = tx.Exec(ctx, `
			INSERT INTO folders (name, owner_id, my_folder, created_by) VALUES ('My Folder', $1, true, $1)
			ON CONFLICT (owner_id) WHERE my_folder DO NOTHING`, userID)
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `
			INSERT INTO sessions (token_hash, user_id, expires_at)
			VALUES ($1, $2, $3)`,
			hash(token), userID, time.Now().Add(SessionDuration))
		return err
	})
	if err != nil {
		return "", fmt.Errorf("save session: %w", err)
	}
	return token, nil
}

// UserByToken returns the user a session belongs to, or ErrNoSession.
func (s *Store) UserByToken(ctx context.Context, token string) (User, error) {
	var u User
	err := s.pool.QueryRow(ctx, `
		SELECT users.id, users.email, users.name
		FROM sessions
		JOIN users ON users.id = sessions.user_id
		WHERE sessions.token_hash = $1 AND sessions.expires_at > now()`,
		hash(token),
	).Scan(&u.ID, &u.Email, &u.Name)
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
