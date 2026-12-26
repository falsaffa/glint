package auth

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/audit"
)

const (
	// SetupLinkDuration is how long a setup link works.
	SetupLinkDuration = time.Hour
	// SignInLinkDuration is how long a sign-in link works.
	SignInLinkDuration = 24 * time.Hour
)

// What a setup or sign-in link is for.
const (
	LinkSetup  = "setup"
	LinkSignIn = "sign_in"
)

// Why a setup or sign-in link doesn't work. The page explains each one.
var (
	ErrLinkUnknown = errors.New("link is unknown")
	ErrLinkExpired = errors.New("link has expired")
	ErrLinkUsed    = errors.New("link was used")
	// ErrSetUp means Glint already has a user, so it can't be set up again.
	ErrSetUp = errors.New("already set up")
)

// linkReason is how the sign-in page names a link's problem, or "".
func linkReason(err error) string {
	switch {
	case errors.Is(err, ErrLinkUnknown):
		return "link_invalid"
	case errors.Is(err, ErrLinkExpired):
		return "link_expired"
	case errors.Is(err, ErrLinkUsed):
		return "link_used"
	case errors.Is(err, ErrSetUp):
		return "set_up"
	}
	return ""
}

// Link is a setup or sign-in link that still works.
type Link struct {
	Purpose string
	// UserID, Name, and Email are who a sign-in link is for.
	UserID string
	Name   string
	Email  string
}

// CreateSetupLink returns the token of a new setup link, which replaces any
// before it. It returns ErrSetUp once Glint has a user.
func (s *Store) CreateSetupLink(ctx context.Context) (string, error) {
	token := newToken()
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lockSignIn(ctx, tx); err != nil {
			return err
		}
		if setUp, err := isSetUp(ctx, tx); err != nil {
			return err
		} else if setUp {
			return ErrSetUp
		}
		if _, err := tx.Exec(ctx, `DELETE FROM sign_in_links WHERE purpose = 'setup' AND used_at IS NULL`); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `
			INSERT INTO sign_in_links (purpose, token_hash, expires_at) VALUES ('setup', $1, $2)`,
			hash(token), time.Now().Add(SetupLinkDuration))
		if err != nil {
			return err
		}
		return audit.Record(ctx, tx, audit.Event{Action: glintv1.AuditAction_AUDIT_ACTION_SETUP_LINK_CREATED})
	})
	if err != nil {
		return "", fmt.Errorf("make setup link: %w", err)
	}
	return token, nil
}

// CreateSignInLink returns the token of a new sign-in link for the user, which
// replaces any before it. createdBy is the admin who made it, or "" for the
// glint command.
func (s *Store) CreateSignInLink(ctx context.Context, userID, createdBy string) (string, error) {
	token := newToken()
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `DELETE FROM sign_in_links WHERE user_id = $1 AND used_at IS NULL`, userID); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `
			INSERT INTO sign_in_links (purpose, token_hash, user_id, created_by, expires_at)
			VALUES ('sign_in', $1, $2, nullif($3, '')::uuid, $4)`,
			hash(token), userID, createdBy, time.Now().Add(SignInLinkDuration))
		if err != nil {
			return err
		}
		_, whose, err := asUser(ctx, tx, userID)
		if err != nil {
			return err
		}
		return audit.Record(ctx, tx, audit.Event{
			Action: glintv1.AuditAction_AUDIT_ACTION_SIGN_IN_LINK_CREATED,
			Target: audit.Target{Kind: audit.User, ID: userID, Name: actorOf(whose).Name},
		})
	})
	if err != nil {
		return "", fmt.Errorf("make sign-in link: %w", err)
	}
	return token, nil
}

// Link returns the link with this token, if it still works.
func (s *Store) Link(ctx context.Context, token string) (Link, error) {
	return findLink(ctx, s.pool, token, false)
}

type querier interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// findLink returns the link with this token if it still works. forUpdate
// locks it, inside a transaction.
func findLink(ctx context.Context, db querier, token string, forUpdate bool) (Link, error) {
	if token == "" || len(token) > 100 {
		return Link{}, ErrLinkUnknown
	}
	lock := ""
	if forUpdate {
		lock = " FOR UPDATE OF l"
	}
	var (
		l       Link
		userID  *string
		name    *string
		email   *string
		expires time.Time
		used    bool
		setUp   bool
	)
	err := db.QueryRow(ctx, `
		SELECT l.purpose, l.user_id::text, u.name, u.email, l.expires_at, l.used_at IS NOT NULL,
			EXISTS (SELECT FROM users)
		FROM sign_in_links l LEFT JOIN users u ON u.id = l.user_id
		WHERE l.token_hash = $1`+lock, hash(token),
	).Scan(&l.Purpose, &userID, &name, &email, &expires, &used, &setUp)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return Link{}, ErrLinkUnknown
	case err != nil:
		return Link{}, fmt.Errorf("look up link: %w", err)
	case used:
		return Link{}, ErrLinkUsed
	case !expires.After(time.Now()):
		return Link{}, ErrLinkExpired
	case l.Purpose == LinkSetup && setUp:
		return Link{}, ErrSetUp
	}
	if userID != nil {
		l.UserID, l.Name, l.Email = *userID, *name, *email
	}
	return l, nil
}

// useLink uses up a link that still works, for its purpose.
func useLink(ctx context.Context, tx pgx.Tx, token, purpose string) (Link, error) {
	l, err := findLink(ctx, tx, token, true)
	if err != nil {
		return Link{}, err
	}
	if l.Purpose != purpose {
		return Link{}, ErrLinkUnknown
	}
	_, err = tx.Exec(ctx, `UPDATE sign_in_links SET used_at = now() WHERE token_hash = $1`, hash(token))
	return l, err
}

// SetUpWithIdentity makes the first Admin with a setup link, signed in with
// a provider, and returns their session's token.
func (s *Store) SetUpWithIdentity(ctx context.Context, id Identity, token string) (string, error) {
	return s.setUp(ctx, token, func(tx pgx.Tx) (string, error) {
		return addUser(ctx, tx, id, RoleAdmin)
	})
}

// setUp uses a setup link to make the first Admin with add, and returns their
// session's token.
func (s *Store) setUp(ctx context.Context, token string, add func(pgx.Tx) (string, error)) (string, error) {
	session := newToken()
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lockSignIn(ctx, tx); err != nil {
			return err
		}
		if _, err := useLink(ctx, tx, token, LinkSetup); err != nil {
			return err
		}
		userID, err := add(tx)
		if err != nil {
			return err
		}
		if err := recordJoined(ctx, tx, userID, "Set up Glint, as its first Admin"); err != nil {
			return err
		}
		return startSession(ctx, tx, userID, session, "With the setup link")
	})
	if err != nil {
		return "", err
	}
	return session, nil
}

// SignInWithLink uses a sign-in link: add gives its person another way in,
// and they're signed in. It returns their session's token.
func (s *Store) SignInWithLink(ctx context.Context, token string, add func(tx pgx.Tx, userID string) error) (string, error) {
	return s.signInWithLink(ctx, token, "", add)
}

// signInWithLink is SignInWithLink, for userID if it isn't "".
func (s *Store) signInWithLink(ctx context.Context, token, userID string, add func(tx pgx.Tx, userID string) error) (string, error) {
	session := newToken()
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lockSignIn(ctx, tx); err != nil {
			return err
		}
		l, err := useLink(ctx, tx, token, LinkSignIn)
		if err != nil {
			return err
		}
		if userID != "" && l.UserID != userID {
			return ErrLinkUnknown
		}
		var deactivated bool
		if err := tx.QueryRow(ctx, `SELECT deactivated_at IS NOT NULL FROM users WHERE id = $1`, l.UserID).Scan(&deactivated); err != nil {
			return err
		}
		if deactivated {
			return ErrDeactivated
		}
		if err := add(tx, l.UserID); err != nil {
			return err
		}
		return startSession(ctx, tx, l.UserID, session, "With a sign-in link")
	})
	if err != nil {
		return "", err
	}
	return session, nil
}

// registerLinks adds what the setup and sign-in link pages need.
func (a *Auth) registerLinks(mux *http.ServeMux) {
	mux.HandleFunc("GET /auth/setup", a.setupState)
	mux.HandleFunc("GET /auth/links/{token}", a.describeLink)
}

// setupState says whether Glint has its first Admin yet.
func (a *Auth) setupState(w http.ResponseWriter, r *http.Request) {
	setUp, err := a.store.IsSetUp(r.Context())
	if err != nil {
		slog.Error("checking whether Glint is set up failed", "error", err)
		http.Error(w, "something went wrong in Glint", http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"setUp": setUp})
}

// describeLink tells a link's page whether it works, and who it's for.
func (a *Auth) describeLink(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Referrer-Policy", "no-referrer")
	l, err := a.store.Link(r.Context(), r.PathValue("token"))
	if reason := linkReason(err); reason != "" {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": reason})
		return
	}
	if err != nil {
		slog.Error("opening a link failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "unavailable"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"purpose": l.Purpose, "name": l.Name, "email": l.Email})
}

// errNotTheirs means someone began linking an identity, and someone else's
// browser came back with it.
var errNotTheirs = errors.New("linking was begun by someone else")

// linkIdentity finishes linking a provider's identity to whoever began it, by
// their ID, and goes back to their Account page. They must still be signed in:
// a callback that reaches anyone else's browser links nothing, or whoever sent
// it there could sign in as them afterwards.
func (a *Auth) linkIdentity(w http.ResponseWriter, r *http.Request, p *provider, id Identity, startedBy string) {
	target := a.baseURL.JoinPath("account")
	user, err := a.sessionUser(r)
	if err == nil && (startedBy == "" || user.ID != startedBy) {
		err = errNotTheirs
	}
	if err == nil {
		err = pgx.BeginFunc(r.Context(), a.store.pool, func(tx pgx.Tx) error {
			if err := addIdentity(r.Context(), tx, user.ID, id); err != nil {
				return err
			}
			return recordLinked(r.Context(), tx, user.ID, id, "")
		})
	}
	switch {
	case errors.Is(err, ErrNoSession):
		target.RawQuery = "link_error=signed_out"
	case errors.Is(err, errNotTheirs):
		slog.Warn("linking an identity refused", "provider", p.Name, "reason", "it was begun by someone else")
		target.RawQuery = "link_error=another_account"
	case errors.Is(err, ErrIdentityTaken):
		target.RawQuery = "link_error=identity_taken"
	case err != nil:
		slog.Error("linking an identity failed", "provider", p.Name, "error", err)
		target.RawQuery = "link_error=failed"
	default:
		target.RawQuery = "linked=1"
	}
	http.Redirect(w, r, target.String(), http.StatusFound)
}

// sessionUser returns who is signed in, or ErrNoSession.
func (a *Auth) sessionUser(r *http.Request) (User, error) {
	c, err := r.Cookie(a.cookieName(sessionCookie))
	if err != nil {
		return User{}, ErrNoSession
	}
	return a.store.UserByToken(r.Context(), c.Value)
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(value)
}

// AdminByEmail returns the active Admin with this email, ignoring case, for
// the glint command. It returns ErrNotInvited if there's none.
func (s *Store) AdminByEmail(ctx context.Context, email string) (User, error) {
	var u User
	err := s.pool.QueryRow(ctx, `
		SELECT id, email, name, role FROM users
		WHERE lower(email) = lower($1) AND role = 'admin' AND deactivated_at IS NULL`, email,
	).Scan(&u.ID, &u.Email, &u.Name, &u.Role)
	if errors.Is(err, pgx.ErrNoRows) {
		return User{}, ErrNotInvited
	}
	if err != nil {
		return User{}, fmt.Errorf("look up admin: %w", err)
	}
	return u, nil
}
