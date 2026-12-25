package auth

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/mail"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/audit"
)

// challengeDuration is how long someone has to answer a passkey's challenge.
const challengeDuration = 5 * time.Minute

// maxPasskeyBody is far more than any passkey's answer.
const maxPasskeyBody = 64 << 10

// Why a passkey didn't sign someone in.
var (
	// ErrUnknownPasskey means no one in Glint has the passkey, perhaps because
	// it was removed.
	ErrUnknownPasskey = errors.New("unknown passkey")
	// errNoChallenge means the challenge was answered already, expired, or
	// was never sent to this browser.
	errNoChallenge = errors.New("no such challenge")
)

// ceremony is what Glint remembers between sending a passkey's challenge and
// checking the answer.
type ceremony struct {
	Session webauthn.SessionData `json:"session"`
	// UserID is who it's for. For setting up or joining, it's the new
	// account's ID.
	UserID string `json:"userId,omitempty"`
	Name   string `json:"name,omitempty"`
	Email  string `json:"email,omitempty"`
	// Link is the token of the setup link, sign-in link, or invitation it
	// began with.
	Link string `json:"link,omitempty"`
}

// passkeyUser is someone as WebAuthn needs them.
type passkeyUser struct {
	id          uuid.UUID
	email, name string
	credentials []webauthn.Credential
}

// The user handle is the user's ID, so it carries nothing personal.
func (u *passkeyUser) WebAuthnID() []byte                         { return u.id[:] }
func (u *passkeyUser) WebAuthnName() string                       { return u.email }
func (u *passkeyUser) WebAuthnDisplayName() string                { return u.name }
func (u *passkeyUser) WebAuthnCredentials() []webauthn.Credential { return u.credentials }

// registerPasskeys adds the endpoints that make and check passkeys. They work
// without a session, so they're not API methods, but pages on other origins
// can't call them.
func (a *Auth) registerPasskeys(mux *http.ServeMux) {
	origins := http.NewCrossOriginProtection()
	handle := func(pattern string, h http.HandlerFunc) {
		mux.Handle(pattern, origins.Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if a.passkeys == nil {
				writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "unavailable"})
				return
			}
			r.Body = http.MaxBytesReader(w, r.Body, maxPasskeyBody)
			h(w, r)
		})))
	}
	handle("POST /auth/passkey/sign-in/start", a.startPasskeySignIn)
	handle("POST /auth/passkey/sign-in/finish", a.finishPasskeySignIn)
	handle("POST /auth/passkey/register/start", a.startPasskeyRegistration)
	handle("POST /auth/passkey/register/finish", a.finishPasskeyRegistration)
}

func (a *Auth) startPasskeySignIn(w http.ResponseWriter, r *http.Request) {
	options, session, err := a.passkeys.BeginDiscoverableLogin(webauthn.WithUserVerification(protocol.VerificationRequired))
	if err != nil {
		a.passkeyFailed(w, "failed", err)
		return
	}
	a.sendChallenge(w, r, "sign_in", ceremony{Session: *session}, options)
}

func (a *Auth) finishPasskeySignIn(w http.ResponseWriter, r *http.Request) {
	c, err := a.takeChallenge(w, r, "sign_in")
	if err != nil {
		a.passkeyFailed(w, "failed", err)
		return
	}
	answer, err := protocol.ParseCredentialRequestResponseBody(r.Body)
	if err != nil {
		a.passkeyFailed(w, "failed", err)
		return
	}
	var deactivated bool
	user, credential, err := a.passkeys.ValidatePasskeyLogin(func(_, handle []byte) (webauthn.User, error) {
		u, off, err := a.store.passkeyUser(r.Context(), handle)
		deactivated = off
		return u, err
	}, c.Session, answer)
	switch {
	case deactivated:
		if id, err := uuid.FromBytes(answer.Response.UserHandle); err == nil {
			a.store.refusedUser(r.Context(), id.String())
		}
		a.passkeyFailed(w, "deactivated", ErrDeactivated)
		return
	case errors.Is(err, ErrUnknownPasskey):
		a.passkeyFailed(w, "unknown_passkey", err)
		return
	case err != nil:
		// It also fails if the passkey isn't among its user's, which is
		// the same as being unknown.
		a.passkeyFailed(w, "failed", err)
		return
	case credential.Authenticator.CloneWarning:
		a.passkeyFailed(w, "failed", errors.New("the passkey's counter went backwards, so it may have been copied"))
		return
	}
	token, err := a.store.signInWithPasskey(r.Context(), user.(*passkeyUser).id.String(), credential)
	if errors.Is(err, ErrUnknownPasskey) {
		a.passkeyFailed(w, "unknown_passkey", err)
		return
	}
	if err != nil {
		a.passkeyFailed(w, "failed", err)
		return
	}
	a.signedIn(w, token)
}

// registration is what a page sends to start making a passkey.
type registration struct {
	// Purpose is setup, link, invite, or add.
	Purpose string `json:"purpose"`
	// Token is the setup link's, sign-in link's, or invitation's token.
	Token string `json:"token"`
	// Name and Email are the first Admin's, for setup.
	Name  string `json:"name"`
	Email string `json:"email"`
}

func (a *Auth) startPasskeyRegistration(w http.ResponseWriter, r *http.Request) {
	var req registration
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		a.passkeyFailed(w, "failed", err)
		return
	}
	c := ceremony{Link: req.Token}
	switch req.Purpose {
	case "setup":
		if _, err := a.store.Link(r.Context(), req.Token); err != nil {
			a.linkFailed(w, err)
			return
		}
		name, email, problem := checkNameAndEmail(req.Name, req.Email)
		if problem != "" {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid", "message": problem})
			return
		}
		c.UserID, c.Name, c.Email = uuid.NewString(), name, email
	case "link":
		l, err := a.store.Link(r.Context(), req.Token)
		if err == nil && l.Purpose != LinkSignIn {
			err = ErrLinkUnknown
		}
		if err != nil {
			a.linkFailed(w, err)
			return
		}
		c.UserID, c.Name, c.Email = l.UserID, l.Name, l.Email
	case "invite":
		// The account takes the invitation's name and email.
		i, err := a.store.Invitation(r.Context(), req.Token)
		if err != nil {
			a.linkFailed(w, err)
			return
		}
		c.UserID, c.Name, c.Email = uuid.NewString(), i.Name, i.Email
	case "add":
		user, err := a.sessionUser(r)
		if errors.Is(err, ErrNoSession) {
			a.passkeyFailed(w, "signed_out", err)
			return
		}
		if err != nil {
			a.passkeyFailed(w, "failed", err)
			return
		}
		c.UserID, c.Name, c.Email, c.Link = user.ID, user.Name, user.Email, ""
	default:
		a.passkeyFailed(w, "failed", fmt.Errorf("unknown purpose %q", req.Purpose))
		return
	}
	user := &passkeyUser{id: uuid.MustParse(c.UserID), email: c.Email, name: c.Name}
	existing, err := a.store.credentials(r.Context(), c.UserID)
	if err != nil {
		a.passkeyFailed(w, "failed", err)
		return
	}
	// The browser won't make a second passkey for this Glint on the same device.
	exclude := make([]protocol.CredentialDescriptor, 0, len(existing))
	for _, cred := range existing {
		exclude = append(exclude, cred.Descriptor())
	}
	options, session, err := a.passkeys.BeginRegistration(user, webauthn.WithExclusions(exclude))
	if err != nil {
		a.passkeyFailed(w, "failed", err)
		return
	}
	c.Session = *session
	a.sendChallenge(w, r, req.Purpose, c, options)
}

func (a *Auth) finishPasskeyRegistration(w http.ResponseWriter, r *http.Request) {
	purpose := r.URL.Query().Get("purpose")
	if purpose != "setup" && purpose != "link" && purpose != "invite" && purpose != "add" {
		a.passkeyFailed(w, "failed", fmt.Errorf("unknown purpose %q", purpose))
		return
	}
	c, err := a.takeChallenge(w, r, purpose)
	if err != nil {
		a.passkeyFailed(w, "failed", err)
		return
	}
	answer, err := protocol.ParseCredentialCreationResponseBody(r.Body)
	if err != nil {
		a.passkeyFailed(w, "failed", err)
		return
	}
	user := &passkeyUser{id: uuid.MustParse(c.UserID), email: c.Email, name: c.Name}
	credential, err := a.passkeys.CreateCredential(user, c.Session, answer)
	if err != nil {
		a.passkeyFailed(w, "failed", err)
		return
	}
	ctx := r.Context()
	var token string
	switch purpose {
	case "setup":
		token, err = a.store.setUp(ctx, c.Link, func(tx pgx.Tx) (string, error) {
			userID, err := addAccount(ctx, tx, c.UserID, c.Email, c.Name, RoleAdmin)
			if err != nil {
				return "", err
			}
			return userID, addPasskey(ctx, tx, userID, credential)
		})
	case "link":
		token, err = a.store.signInWithLink(ctx, c.Link, c.UserID, func(tx pgx.Tx, userID string) error {
			if err := addPasskey(ctx, tx, userID, credential); err != nil {
				return err
			}
			return recordPasskey(ctx, tx, userID, "With a sign-in link")
		})
	case "invite":
		token, err = a.store.join(ctx, "With an invitation", func(tx pgx.Tx) (string, error) {
			return useInvitation(ctx, tx, c.Link, func(i Invitation) (string, error) {
				userID, err := addAccount(ctx, tx, c.UserID, i.Email, i.Name, i.Role)
				if err != nil {
					return "", err
				}
				return userID, addPasskey(ctx, tx, userID, credential)
			})
		})
	case "add":
		// Still signed in as the same person.
		user, signedIn := a.sessionUser(r)
		if signedIn != nil || user.ID != c.UserID {
			a.passkeyFailed(w, "signed_out", ErrNoSession)
			return
		}
		err = pgx.BeginFunc(ctx, a.store.pool, func(tx pgx.Tx) error {
			if err := addPasskey(ctx, tx, user.ID, credential); err != nil {
				return err
			}
			return recordPasskey(ctx, tx, user.ID, "")
		})
	}
	if errors.Is(err, ErrDeactivated) {
		a.store.refusedUser(ctx, c.UserID)
		a.passkeyFailed(w, "deactivated", err)
		return
	}
	if err != nil {
		a.linkFailed(w, err)
		return
	}
	if token == "" {
		writeJSON(w, http.StatusOK, map[string]string{})
		return
	}
	a.signedIn(w, token)
}

// sendChallenge remembers a ceremony, and sends its options to the browser.
// Only this browser can answer it, since the challenge's ID is in a cookie.
func (a *Auth) sendChallenge(w http.ResponseWriter, r *http.Request, purpose string, c ceremony, options any) {
	data, err := json.Marshal(c)
	if err != nil {
		a.passkeyFailed(w, "failed", err)
		return
	}
	var id string
	err = pgx.BeginFunc(r.Context(), a.store.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(r.Context(), `DELETE FROM passkey_challenges WHERE expires_at <= now()`); err != nil {
			return err
		}
		return tx.QueryRow(r.Context(), `
			INSERT INTO passkey_challenges (purpose, data, expires_at) VALUES ($1, $2, $3) RETURNING id`,
			purpose, data, time.Now().Add(challengeDuration)).Scan(&id)
	})
	if err != nil {
		a.passkeyFailed(w, "failed", err)
		return
	}
	http.SetCookie(w, a.cookie(passkeyCookie, id, "/auth/passkey/", int(challengeDuration.Seconds())))
	writeJSON(w, http.StatusOK, options)
}

// takeChallenge returns the ceremony this browser began, for purpose, and
// forgets it, so it can be answered only once.
func (a *Auth) takeChallenge(w http.ResponseWriter, r *http.Request, purpose string) (ceremony, error) {
	http.SetCookie(w, a.cookie(passkeyCookie, "", "/auth/passkey/", -1))
	cookie, err := r.Cookie(passkeyCookie)
	if err != nil || uuid.Validate(cookie.Value) != nil {
		return ceremony{}, errNoChallenge
	}
	var data []byte
	err = a.store.pool.QueryRow(r.Context(), `
		DELETE FROM passkey_challenges WHERE id = $1 AND purpose = $2 AND expires_at > now() RETURNING data`,
		cookie.Value, purpose).Scan(&data)
	if errors.Is(err, pgx.ErrNoRows) {
		return ceremony{}, errNoChallenge
	}
	if err != nil {
		return ceremony{}, err
	}
	var c ceremony
	err = json.Unmarshal(data, &c)
	return c, err
}

func (a *Auth) signedIn(w http.ResponseWriter, token string) {
	http.SetCookie(w, a.cookie(sessionCookie, token, "/", int(SessionDuration.Seconds())))
	writeJSON(w, http.StatusOK, map[string]string{})
}

// linkFailed explains why a link didn't work, or that something else failed.
func (a *Auth) linkFailed(w http.ResponseWriter, err error) {
	if reason := linkReason(err); reason != "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": reason})
		return
	}
	a.passkeyFailed(w, "failed", err)
}

// passkeyFailed tells the page why, which it explains.
func (a *Auth) passkeyFailed(w http.ResponseWriter, reason string, err error) {
	status := http.StatusBadRequest
	if reason == "signed_out" {
		status = http.StatusUnauthorized
	}
	var protocolErr *protocol.Error
	if errors.As(err, &protocolErr) {
		// Its details say which check failed, and hold nothing secret.
		slog.Warn("passkey refused", "reason", reason, "error", err, "details", protocolErr.DevInfo)
	} else {
		slog.Warn("passkey refused", "reason", reason, "error", err)
	}
	writeJSON(w, status, map[string]string{"error": reason})
}

// checkNameAndEmail tidies a new person's name and email, or says what's wrong.
func checkNameAndEmail(name, email string) (string, string, string) {
	name, email = strings.TrimSpace(name), strings.TrimSpace(email)
	if name == "" || utf8.RuneCountInString(name) > 100 {
		return "", "", "Enter your name, in at most 100 characters."
	}
	address, err := mail.ParseAddress(email)
	if err != nil || address.Address != email || len(email) > 254 {
		return "", "", "Enter your email address, such as ada@example.com."
	}
	return name, email, ""
}

// passkeyUser returns the user with a passkey's user handle, and whether
// they're deactivated.
func (s *Store) passkeyUser(ctx context.Context, handle []byte) (*passkeyUser, bool, error) {
	id, err := uuid.FromBytes(handle)
	if err != nil {
		return nil, false, ErrUnknownPasskey
	}
	u := &passkeyUser{id: id}
	var deactivated bool
	err = s.pool.QueryRow(ctx, `SELECT email, name, deactivated_at IS NOT NULL FROM users WHERE id = $1`, id).
		Scan(&u.email, &u.name, &deactivated)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, false, ErrUnknownPasskey
	}
	if err != nil {
		return nil, false, err
	}
	if deactivated {
		return nil, true, ErrDeactivated
	}
	u.credentials, err = s.credentials(ctx, id.String())
	if err != nil {
		return nil, false, err
	}
	if len(u.credentials) == 0 {
		return nil, false, ErrUnknownPasskey
	}
	return u, false, nil
}

// credentials returns the user's passkeys.
func (s *Store) credentials(ctx context.Context, userID string) ([]webauthn.Credential, error) {
	rows, err := s.pool.Query(ctx, `SELECT credential FROM passkeys WHERE user_id = $1`, userID)
	if err != nil {
		return nil, fmt.Errorf("list passkeys: %w", err)
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (webauthn.Credential, error) {
		var c webauthn.Credential
		var data []byte
		if err := row.Scan(&data); err != nil {
			return c, err
		}
		return c, json.Unmarshal(data, &c)
	})
}

// signInWithPasskey saves what signing in changed about the passkey, such as
// its counter, and returns a new session's token.
func (s *Store) signInWithPasskey(ctx context.Context, userID string, credential *webauthn.Credential) (string, error) {
	data, err := json.Marshal(credential)
	if err != nil {
		return "", err
	}
	token := newToken()
	err = pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `
			UPDATE passkeys SET credential = $3, last_used_at = now()
			WHERE user_id = $1 AND credential_id = $2`, userID, credential.ID, data)
		if err != nil {
			return err
		}
		// Removed while it was being used.
		if tag.RowsAffected() == 0 {
			return ErrUnknownPasskey
		}
		return startSession(ctx, tx, userID, token, "With a passkey")
	})
	if err != nil {
		return "", err
	}
	return token, nil
}

// addPasskey saves a new passkey for the user, named for how many they have.
func addPasskey(ctx context.Context, tx pgx.Tx, userID string, credential *webauthn.Credential) error {
	data, err := json.Marshal(credential)
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `
		INSERT INTO passkeys (user_id, credential_id, credential, name)
		VALUES ($1, $2, $3, 'Passkey ' || (SELECT count(*) + 1 FROM passkeys WHERE user_id = $1))`,
		userID, credential.ID, data)
	if err != nil {
		return fmt.Errorf("add passkey: %w", err)
	}
	return nil
}

// recordPasskey records that a user added a passkey to their account.
func recordPasskey(ctx context.Context, tx pgx.Tx, userID, detail string) error {
	return recordAsUser(ctx, tx, userID, audit.Event{Action: glintv1.AuditAction_AUDIT_ACTION_PASSKEY_ADDED, Detail: detail})
}
