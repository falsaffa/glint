package email

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/mail"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/audit"
	"github.com/falsaffa/glint/backend/internal/notify"
	"github.com/falsaffa/glint/backend/internal/secret"
)

// ErrNotSetUp means that no Admin has set up email.
var ErrNotSetUp = errors.New("email isn't set up")

// errPassword means that the saved password can't be decrypted.
var errPassword = &Problem{message: "Glint can't read the saved password, since GLINT_ENCRYPTION_KEY has changed. Enter it again in Settings › Email."}

// sealedFor is what the password is encrypted for.
const sealedFor = "email_settings"

// Settings are the mail server that email goes through, without its password.
type Settings struct {
	Server      string
	Port        int
	Encryption  Encryption
	Username    string
	FromAddress string
	FromName    string
	ReplyTo     string
	// LastSentAt is when an email was last sent, and Problem why the last one
	// wasn't, or empty if it was.
	LastSentAt *time.Time
	Problem    string
	ProblemAt  *time.Time

	updatedAt time.Time
}

// sameServer is whether a password saved for these settings may be used for
// the others.
func (s Settings) sameServer(o Settings) bool {
	return s.Server == o.Server && s.Port == o.Port && s.Encryption == o.Encryption && s.Username == o.Username
}

func (s Settings) smtp(password, hello string) *SMTP {
	out := &SMTP{
		Server: s.Server, Port: s.Port, Encryption: s.Encryption, Username: s.Username, Password: password,
		From: mail.Address{Name: s.FromName, Address: s.FromAddress}, Hello: hello,
	}
	if s.ReplyTo != "" {
		out.ReplyTo = &mail.Address{Address: s.ReplyTo}
	}
	return out
}

// Store keeps the settings, with the password sealed.
type Store struct {
	pool *pgxpool.Pool
	box  *secret.Box
}

func NewStore(pool *pgxpool.Pool, box *secret.Box) *Store {
	return &Store{pool: pool, box: box}
}

const columns = `server, port, encryption, username, from_address, from_name, reply_to, last_sent_at, problem, problem_at, updated_at, password`

func scan(row pgx.Row) (Settings, []byte, error) {
	var s Settings
	var sealed []byte
	err := row.Scan(&s.Server, &s.Port, &s.Encryption, &s.Username, &s.FromAddress, &s.FromName, &s.ReplyTo,
		&s.LastSentAt, &s.Problem, &s.ProblemAt, &s.updatedAt, &sealed)
	if errors.Is(err, pgx.ErrNoRows) {
		return Settings{}, nil, ErrNotSetUp
	}
	if err != nil {
		return Settings{}, nil, fmt.Errorf("read email settings: %w", err)
	}
	return s, sealed, nil
}

// Get returns the settings, or ErrNotSetUp.
func (s *Store) Get(ctx context.Context) (Settings, error) {
	got, _, err := scan(s.pool.QueryRow(ctx, `SELECT `+columns+` FROM email_settings`))
	return got, err
}

// withPassword is Get with the password too, which is only for sending.
func (s *Store) withPassword(ctx context.Context) (Settings, string, error) {
	got, sealed, err := scan(s.pool.QueryRow(ctx, `SELECT `+columns+` FROM email_settings`))
	if err != nil || sealed == nil {
		return got, "", err
	}
	password, err := s.box.Open(sealed, sealedFor)
	if err != nil {
		return got, "", errPassword
	}
	return got, password, nil
}

var encryptionNames = map[Encryption]string{STARTTLS: "STARTTLS", TLS: "TLS", None: "None"}

// changes are what the audit log says about going from one to the other. Empty
// settings are none.
func changes(before, after Settings) []audit.Change {
	address := func(s Settings) string {
		if s.Server == "" {
			return ""
		}
		return net.JoinHostPort(s.Server, strconv.Itoa(s.Port))
	}
	return audit.Changed(
		audit.Change{What: "Server", Before: address(before), After: address(after)},
		audit.Change{What: "Encryption", Before: encryptionNames[before.Encryption], After: encryptionNames[after.Encryption]},
		audit.Change{What: "Username", Before: before.Username, After: after.Username},
		audit.Change{What: "From address", Before: before.FromAddress, After: after.FromAddress},
		audit.Change{What: "From name", Before: before.FromName, After: after.FromName},
		audit.Change{What: "Reply-to address", Before: before.ReplyTo, After: after.ReplyTo},
	)
}

// record puts a change in the audit log, and tells the other Admins: whoever
// controls the mail server can read every invitation and sign-in link.
func record(ctx context.Context, tx pgx.Tx, by notify.Actor, changed []audit.Change, title, detail string) error {
	if err := audit.Record(ctx, tx, audit.Event{
		Action: glintv1.AuditAction_AUDIT_ACTION_SETTINGS_CHANGED,
		Target: audit.Target{Kind: audit.Settings, Name: "Email"}, Changes: changed,
	}); err != nil {
		return err
	}
	return notify.Admins(ctx, tx, by, notify.Event{Title: by.Name + " " + title, Detail: detail, Target: notify.Target{Kind: notify.Email}})
}

// Save replaces the settings, which an email was just sent with. newPassword is
// whether the password was entered now, rather than kept.
func (s *Store) Save(ctx context.Context, by notify.Actor, next Settings, password string, newPassword bool) (Settings, error) {
	var sealed []byte
	if next.Username != "" {
		sealed = s.box.Seal(password, sealedFor)
	}
	err := s.change(ctx, func(tx pgx.Tx, before Settings, existed bool) error {
		if _, err := tx.Exec(ctx, `
			INSERT INTO email_settings (server, port, encryption, username, password, from_address, from_name, reply_to, updated_by, last_sent_at)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, nullif($9, '')::uuid, now())
			ON CONFLICT (id) DO UPDATE SET server = excluded.server, port = excluded.port, encryption = excluded.encryption,
				username = excluded.username, password = excluded.password, from_address = excluded.from_address,
				from_name = excluded.from_name, reply_to = excluded.reply_to, updated_by = excluded.updated_by,
				updated_at = now(), last_sent_at = now(), problem = '', problem_at = NULL`,
			next.Server, next.Port, string(next.Encryption), next.Username, sealed, next.FromAddress, next.FromName, next.ReplyTo, by.ID); err != nil {
			return fmt.Errorf("save email settings: %w", err)
		}
		changed := changes(before, next)
		if newPassword {
			changed = append(changed, audit.Change{What: "Password", After: "New"})
		}
		if len(changed) == 0 {
			return nil
		}
		title := "changed the email settings"
		if !existed {
			title = "set up email"
		}
		return record(ctx, tx, by, changed, title, "It goes through "+next.Server+", from "+next.FromAddress)
	})
	if err != nil {
		return Settings{}, err
	}
	return s.Get(ctx)
}

// Delete removes the settings, if there are any.
func (s *Store) Delete(ctx context.Context, by notify.Actor) error {
	return s.change(ctx, func(tx pgx.Tx, before Settings, existed bool) error {
		if !existed {
			return nil
		}
		if _, err := tx.Exec(ctx, `DELETE FROM email_settings`); err != nil {
			return fmt.Errorf("remove email settings: %w", err)
		}
		return record(ctx, tx, by, changes(before, Settings{}), "removed the email settings",
			"Glint doesn't email invitations or sign-in links until it's set up again")
	})
}

// change runs a change in a transaction, given how the settings were.
func (s *Store) change(ctx context.Context, change func(tx pgx.Tx, before Settings, existed bool) error) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		// Changes at the same time take turns, so each knows what it changed.
		// There may be no row of email's own to wait for.
		if _, err := tx.Exec(ctx, `SELECT FROM settings FOR UPDATE`); err != nil {
			return fmt.Errorf("wait for other changes: %w", err)
		}
		before, _, err := scan(tx.QueryRow(ctx, `SELECT `+columns+` FROM email_settings`))
		if err != nil && !errors.Is(err, ErrNotSetUp) {
			return err
		}
		return change(tx, before, err == nil)
	})
}

// ended notes how sending with these settings ended: with a problem, or "" for
// sent. Settings that changed meanwhile are left alone.
func (s *Store) ended(ctx context.Context, with Settings, problem string) error {
	_, err := s.pool.Exec(ctx, `
		UPDATE email_settings SET problem = $2,
			problem_at = CASE WHEN $2 = '' THEN NULL ELSE now() END,
			last_sent_at = CASE WHEN $2 = '' THEN now() ELSE last_sent_at END
		WHERE updated_at = $1`, with.updatedAt, problem)
	if err != nil {
		return fmt.Errorf("note how sending an email ended: %w", err)
	}
	return nil
}
