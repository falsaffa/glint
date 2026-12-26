package email

import (
	"bytes"
	"context"
	"errors"
	"net/url"
	"strings"
	"testing"

	"connectrpc.com/connect"
	"github.com/jackc/pgx/v5/pgxpool"
	"google.golang.org/protobuf/encoding/protojson"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/database"
	"github.com/falsaffa/glint/backend/internal/email/emailtest"
	"github.com/falsaffa/glint/backend/internal/secret"
	"github.com/falsaffa/glint/backend/internal/testdb"
	"github.com/falsaffa/glint/backend/migrations"
)

type fixture struct {
	*Service
	pool   *pgxpool.Pool
	server *emailtest.Server
	// ada and bea are Admins, and ed is an Editor.
	ada, bea, ed context.Context
}

func newBox(t *testing.T, key string) *secret.Box {
	t.Helper()
	box, err := secret.NewBox(strings.Repeat(key, 32))
	if err != nil {
		t.Fatal(err)
	}
	return box
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	pool, err := database.Open(t.Context(), testdb.New(t), "")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if _, err := database.Migrate(t.Context(), pool, migrations.FS); err != nil {
		t.Fatal(err)
	}
	server := emailtest.Start(t, func(s *emailtest.Server) {
		s.STARTTLS, s.Auth, s.Username, s.Password = true, "PLAIN", "glint", "hush"
	})
	base := &url.URL{Scheme: "https", Host: "glint.example.com"}
	mailer := NewMailer(NewStore(pool, newBox(t, "a")), base, false)
	mailer.roots = server.Roots
	f := &fixture{Service: &Service{Mailer: mailer, BaseURL: base}, pool: pool, server: server}
	people := auth.NewStore(pool)
	as := func(name string, role auth.Role) context.Context {
		id, err := people.AddUser(t.Context(), auth.Identity{Issuer: "test", Subject: name, Email: name + "@example.com", Name: name}, role)
		if err != nil {
			t.Fatal(err)
		}
		return auth.WithUser(t.Context(), auth.User{ID: id, Name: name, Email: name + "@example.com", Role: role})
	}
	f.ada, f.bea, f.ed = as("ada", auth.RoleAdmin), as("bea", auth.RoleAdmin), as("ed", auth.RoleEditor)
	return f
}

// request has settings that work, with the password.
func (f *fixture) request() *glintv1.UpdateEmailSettingsRequest {
	password := "hush"
	return &glintv1.UpdateEmailSettingsRequest{
		Server: "127.0.0.1", Port: uint32(f.server.Port), Encryption: glintv1.EmailEncryption_EMAIL_ENCRYPTION_STARTTLS,
		Username: "glint", Password: &password, FromAddress: "glint@example.com", FromName: "Glint",
	}
}

func (f *fixture) save(ctx context.Context, req *glintv1.UpdateEmailSettingsRequest) (*glintv1.UpdateEmailSettingsResponse, error) {
	res, err := f.UpdateEmailSettings(ctx, connect.NewRequest(req))
	if err != nil {
		return nil, err
	}
	return res.Msg, nil
}

func (f *fixture) get(t *testing.T) *glintv1.EmailSettings {
	t.Helper()
	res, err := f.GetEmailSettings(f.ada, connect.NewRequest(&glintv1.GetEmailSettingsRequest{}))
	if err != nil {
		t.Fatal(err)
	}
	return res.Msg.Settings
}

// told returns what's under someone's bell, oldest first.
func (f *fixture) told(t *testing.T, ctx context.Context) string {
	t.Helper()
	var all string
	if err := f.pool.QueryRow(t.Context(), `
		SELECT coalesce(string_agg(title || ': ' || detail, E'\n' ORDER BY id), '') FROM notifications
		WHERE user_id = $1 AND for_admins AND target_kind = 'email'`, auth.CurrentUser(ctx).ID).Scan(&all); err != nil {
		t.Fatal(err)
	}
	return all
}

func TestSettingUpEmail(t *testing.T) {
	f := newFixture(t)
	if on, err := f.Mailer.IsSetUp(t.Context()); on || err != nil || f.get(t) != nil {
		t.Fatalf("a new Glint has email: %v, %v", on, err)
	}
	if err := f.Mailer.Send(t.Context(), hello); !errors.Is(err, ErrNotSetUp) {
		t.Fatalf("got %v", err)
	}
	res, err := f.save(f.ada, f.request())
	if err != nil {
		t.Fatal(err)
	}
	if res.SentTo != "ada@example.com" || res.Settings.LastSentAt == nil || res.Settings.Encryption != glintv1.EmailEncryption_EMAIL_ENCRYPTION_STARTTLS {
		t.Fatalf("got %+v", res)
	}
	if taken := f.server.Taken(); len(taken) != 1 || taken[0].To != "ada@example.com" || !strings.Contains(taken[0].Data, "Test email from Glint") {
		t.Fatalf("took %+v", taken)
	}

	// The next email goes through it, with no restart.
	if on, err := f.Mailer.IsSetUp(t.Context()); !on || err != nil {
		t.Fatalf("got %v, %v", on, err)
	}
	if err := f.Mailer.Send(t.Context(), hello); err != nil {
		t.Fatal(err)
	}
	if taken := f.server.Taken(); len(taken) != 2 || taken[1].To != "ben@example.com" {
		t.Fatalf("took %+v", taken)
	}

	// The password is encrypted, and no answer has it.
	var sealed []byte
	if err := f.pool.QueryRow(t.Context(), `SELECT password FROM email_settings`).Scan(&sealed); err != nil {
		t.Fatal(err)
	}
	answer, _ := protojson.Marshal(res)
	if len(sealed) == 0 || bytes.Contains(sealed, []byte("hush")) || bytes.Contains(answer, []byte("hush")) {
		t.Fatal("the password shows")
	}

	// The other Admin is told, and whoever did it isn't.
	if got := f.told(t, f.bea); got != "ada set up email: It goes through 127.0.0.1, from glint@example.com" {
		t.Fatalf("bea was told %q", got)
	}
	if f.told(t, f.ada) != "" || f.told(t, f.ed) != "" {
		t.Fatal("told more than the other Admins")
	}
}

func TestSettingsThatDontWorkArentSaved(t *testing.T) {
	f := newFixture(t)
	wrong := "wrong"
	req := f.request()
	req.Password = &wrong
	if _, err := f.save(f.ada, req); connect.CodeOf(err) != connect.CodeInvalidArgument || !strings.Contains(err.Error(), "refused the username or password") {
		t.Fatalf("got %v", err)
	}
	if f.get(t) != nil || f.told(t, f.bea) != "" {
		t.Fatal("they were saved")
	}

	// Nor do they replace ones that do.
	if _, err := f.save(f.ada, f.request()); err != nil {
		t.Fatal(err)
	}
	if _, err := f.save(f.ada, req); err == nil {
		t.Fatal("no error")
	}
	if err := f.Mailer.Send(t.Context(), hello); err != nil {
		t.Fatalf("the saved settings: %v", err)
	}
	if got := f.get(t); got.Problem != "" {
		t.Fatalf("a refused change is shown as the saved settings' problem: %q", got.Problem)
	}
}

func TestInvalidSettings(t *testing.T) {
	f := newFixture(t)
	for name, change := range map[string]func(*glintv1.UpdateEmailSettingsRequest){
		"no server":              func(r *glintv1.UpdateEmailSettingsRequest) { r.Server = " " },
		"an address as a server": func(r *glintv1.UpdateEmailSettingsRequest) { r.Server = "smtp://mail.example.com" },
		"a server with a port":   func(r *glintv1.UpdateEmailSettingsRequest) { r.Server = "mail.example.com:587" },
		"no port":                func(r *glintv1.UpdateEmailSettingsRequest) { r.Port = 0 },
		"a port too high":        func(r *glintv1.UpdateEmailSettingsRequest) { r.Port = 65536 },
		"no encryption":          func(r *glintv1.UpdateEmailSettingsRequest) { r.Encryption = 0 },
		"a password unencrypted": func(r *glintv1.UpdateEmailSettingsRequest) {
			r.Encryption = glintv1.EmailEncryption_EMAIL_ENCRYPTION_NONE
		},
		"no password":           func(r *glintv1.UpdateEmailSettingsRequest) { r.Password = nil },
		"no From address":       func(r *glintv1.UpdateEmailSettingsRequest) { r.FromAddress = "" },
		"a name in the address": func(r *glintv1.UpdateEmailSettingsRequest) { r.FromAddress = "Glint <glint@example.com>" },
		"a bad reply-to":        func(r *glintv1.UpdateEmailSettingsRequest) { r.ReplyTo = "help" },
	} {
		req := f.request()
		change(req)
		if _, err := f.save(f.ada, req); connect.CodeOf(err) != connect.CodeInvalidArgument {
			t.Errorf("%s: got %v", name, err)
		}
	}
	if heard := f.server.Heard(); heard != "" {
		t.Fatalf("the server heard %q", heard)
	}
}

// Otherwise an Admin's session would be enough to send the password to a
// server of someone's own.
func TestThePasswordStaysWithItsServer(t *testing.T) {
	f := newFixture(t)
	if _, err := f.save(f.ada, f.request()); err != nil {
		t.Fatal(err)
	}
	other := emailtest.Start(t, func(s *emailtest.Server) { s.STARTTLS, s.Auth = true, "PLAIN" })
	for name, change := range map[string]func(*glintv1.UpdateEmailSettingsRequest){
		"server": func(r *glintv1.UpdateEmailSettingsRequest) { r.Server = "localhost" },
		"port":   func(r *glintv1.UpdateEmailSettingsRequest) { r.Port = uint32(other.Port) },
		"encryption": func(r *glintv1.UpdateEmailSettingsRequest) {
			r.Encryption = glintv1.EmailEncryption_EMAIL_ENCRYPTION_TLS
		},
		"username": func(r *glintv1.UpdateEmailSettingsRequest) { r.Username = "someone" },
	} {
		req := f.request()
		req.Password = nil
		change(req)
		if _, err := f.save(f.ada, req); connect.CodeOf(err) != connect.CodeInvalidArgument || !strings.Contains(err.Error(), "Enter the password again") {
			t.Errorf("%s: got %v", name, err)
		}
	}
	if heard := other.Heard(); heard != "" {
		t.Fatalf("the other server heard %q", heard)
	}

	// Anything else can change without it.
	req := f.request()
	req.Password, req.FromName, req.ReplyTo = nil, "Acme's Glint", "help@example.com"
	if _, err := f.save(f.ada, req); err != nil {
		t.Fatal(err)
	}
	taken := f.server.Taken()
	if last := taken[len(taken)-1]; last.SignedIn != "glint" || !strings.Contains(last.Data, "Reply-To: <help@example.com>") {
		t.Fatalf("got %+v", last)
	}
	var changes string
	if err := f.pool.QueryRow(t.Context(), `SELECT changes::text FROM audit_events WHERE action = 'settings_changed' ORDER BY id DESC LIMIT 1`).Scan(&changes); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(changes, "Acme's Glint") || strings.Contains(changes, "Password") || strings.Contains(changes, "Server") {
		t.Fatalf("recorded %s", changes)
	}
}

func TestSettingsShowHowTheLastEmailWent(t *testing.T) {
	f := newFixture(t)
	if _, err := f.save(f.ada, f.request()); err != nil {
		t.Fatal(err)
	}
	f.server.SetPassword("changed")
	if err := f.Mailer.Send(t.Context(), hello); err == nil {
		t.Fatal("no error")
	}
	if got := f.get(t); !strings.Contains(got.Problem, "refused the username or password") || got.ProblemAt == nil || got.LastSentAt == nil {
		t.Fatalf("got %+v", got)
	}
	f.server.SetPassword("hush")
	res, err := f.SendTestEmail(f.bea, connect.NewRequest(&glintv1.SendTestEmailRequest{}))
	if err != nil || res.Msg.SentTo != "bea@example.com" || res.Msg.Settings.Problem != "" || res.Msg.Settings.ProblemAt != nil {
		t.Fatalf("got %v, %v", res, err)
	}

	// With another encryption key, the page still opens, and says what to do.
	f.Mailer.store.box = newBox(t, "b")
	if err := f.Mailer.Send(t.Context(), hello); err == nil {
		t.Fatal("no error")
	}
	if got := f.get(t); !strings.Contains(got.Problem, "GLINT_ENCRYPTION_KEY") {
		t.Fatalf("got %+v", got)
	}
	if _, err := f.save(f.ada, f.request()); err != nil {
		t.Fatalf("entering it again: %v", err)
	}
}

func TestRemovingEmail(t *testing.T) {
	f := newFixture(t)
	if _, err := f.save(f.ada, f.request()); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if _, err := f.DeleteEmailSettings(f.bea, connect.NewRequest(&glintv1.DeleteEmailSettingsRequest{})); err != nil {
			t.Fatal(err)
		}
	}
	if on, _ := f.Mailer.IsSetUp(t.Context()); on || f.get(t) != nil {
		t.Fatal("still set up")
	}
	// Once, though it was asked for twice.
	if got := f.told(t, f.ada); strings.Count(got, "bea removed the email settings") != 1 {
		t.Fatalf("ada was told %q", got)
	}
	if _, err := f.SendTestEmail(f.ada, connect.NewRequest(&glintv1.SendTestEmailRequest{})); connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Fatalf("got %v", err)
	}
}

func TestOnlyAdminsSetUpEmail(t *testing.T) {
	f := newFixture(t)
	_, get := f.GetEmailSettings(f.ed, connect.NewRequest(&glintv1.GetEmailSettingsRequest{}))
	_, save := f.save(f.ed, f.request())
	_, test := f.SendTestEmail(f.ed, connect.NewRequest(&glintv1.SendTestEmailRequest{}))
	_, remove := f.DeleteEmailSettings(f.ed, connect.NewRequest(&glintv1.DeleteEmailSettingsRequest{}))
	for name, err := range map[string]error{"get": get, "save": save, "test": test, "remove": remove} {
		if connect.CodeOf(err) != connect.CodePermissionDenied {
			t.Errorf("%s: got %v", name, err)
		}
	}
}

func TestEmailGoesToTheLogUntilItsSetUp(t *testing.T) {
	f := newFixture(t)
	var out bytes.Buffer
	f.Mailer.log = Log{Out: &out}
	res, err := f.GetEmailSettings(f.ada, connect.NewRequest(&glintv1.GetEmailSettingsRequest{}))
	if err != nil || !res.Msg.Logged || res.Msg.Settings != nil {
		t.Fatalf("got %v, %v", res, err)
	}
	if err := f.Mailer.Send(t.Context(), hello); err != nil || !strings.Contains(out.String(), "ben@example.com") {
		t.Fatalf("got %q, %v", out.String(), err)
	}
	if _, err := f.save(f.ada, f.request()); err != nil {
		t.Fatal(err)
	}
	out.Reset()
	if err := f.Mailer.Send(t.Context(), hello); err != nil || out.Len() != 0 || len(f.server.Taken()) != 2 {
		t.Fatalf("logged %q, %v", out.String(), err)
	}
}
