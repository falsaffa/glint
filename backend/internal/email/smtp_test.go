package email

import (
	"errors"
	"net/mail"
	"strings"
	"testing"
	"time"

	"github.com/falsaffa/glint/backend/internal/email/emailtest"
)

func toServer(s *emailtest.Server, encryption Encryption) *SMTP {
	return &SMTP{
		Server: "127.0.0.1", Port: s.Port, Encryption: encryption, From: mail.Address{Name: "Glint", Address: "glint@example.com"},
		Hello: "glint.example.com", roots: s.Roots,
	}
}

var hello = Message{To: mail.Address{Name: "Ben", Address: "ben@example.com"}, Subject: "Hi", Text: "Hello.\n.\nBye.", HTML: "<p>Hello</p>"}

func TestSendsWithEachEncryptionAndWayOfSigningIn(t *testing.T) {
	for name, tt := range map[string]struct {
		encryption Encryption
		auth       string
	}{
		"STARTTLS and PLAIN": {STARTTLS, "LOGIN PLAIN"},
		"STARTTLS and LOGIN": {STARTTLS, "LOGIN XOAUTH2"},
		"TLS and PLAIN":      {TLS, "PLAIN"},
		"TLS and LOGIN":      {TLS, "login"},
		"STARTTLS alone":     {STARTTLS, ""},
		"TLS alone":          {TLS, ""},
		"no encryption":      {None, ""},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			server := emailtest.Start(t, func(s *emailtest.Server) {
				s.TLS, s.STARTTLS = tt.encryption == TLS, tt.encryption != TLS
				s.Auth, s.Username, s.Password = tt.auth, "glint", "hush"
			})
			s := toServer(server, tt.encryption)
			if tt.auth != "" {
				s.Username, s.Password = "glint", "hush"
			}
			if err := s.Send(t.Context(), hello); err != nil {
				t.Fatal(err)
			}
			taken := server.Taken()
			if len(taken) != 1 {
				t.Fatalf("took %d emails", len(taken))
			}
			got := taken[0]
			if got.From != "glint@example.com" || got.To != "ben@example.com" || got.SignedIn != s.Username || got.Encrypted != (tt.encryption != None) {
				t.Fatalf("got %+v", got)
			}
			// A line of only a dot doesn't end the email early.
			if !strings.Contains(got.Data, "Hello.\r\n.\r\nBye.") {
				t.Fatalf("got %q", got.Data)
			}
			if !strings.Contains(server.Heard(), "EHLO glint.example.com") || strings.Contains(server.Heard(), "localhost") {
				t.Fatalf("greeted with %q", server.Heard())
			}
		})
	}
}

func TestSaysWhyAnEmailWasntSent(t *testing.T) {
	for name, tt := range map[string]struct {
		server func(*emailtest.Server)
		smtp   func(*SMTP)
		want   []string
	}{
		"nothing there":                    {nil, func(s *SMTP) { s.Port = 1 }, []string{"can't reach 127.0.0.1 on port 1"}},
		"STARTTLS on a TLS port":           {func(s *emailtest.Server) { s.Silent = true }, nil, []string{"didn't answer as a mail server", "choose TLS"}},
		"TLS on a STARTTLS port":           {nil, func(s *SMTP) { s.Encryption = TLS }, []string{"doesn't start with TLS", "Choose STARTTLS"}},
		"STARTTLS isn't offered":           {func(s *emailtest.Server) { s.STARTTLS = false }, nil, []string{"doesn't offer STARTTLS"}},
		"a certificate nobody vouches for": {nil, func(s *SMTP) { s.roots = nil }, []string{"certificate isn't valid for 127.0.0.1"}},
		"another server's certificate":     {nil, func(s *SMTP) { s.Server = "localhost" }, []string{"certificate isn't valid for localhost"}},
		"the wrong password": {nil, func(s *SMTP) { s.Password = "wrong" },
			[]string{"refused the username or password", "535 5.7.8 Username and Password not accepted. 5.7.8 See https://mail.example.com/help"}},
		"no way to sign in":      {func(s *emailtest.Server) { s.Auth = "" }, nil, []string{"doesn't take a username and password"}},
		"only other ways":        {func(s *emailtest.Server) { s.Auth = "XOAUTH2" }, nil, []string{"needs PLAIN or LOGIN"}},
		"it wants a password":    {func(s *emailtest.Server) { s.Refuse = map[string]string{"MAIL": "530 5.7.0 Authentication required"} }, func(s *SMTP) { s.Username = "" }, []string{"needs a username and password"}},
		"not from this address":  {func(s *emailtest.Server) { s.Refuse = map[string]string{"MAIL": "553 not yours"} }, nil, []string{"won't send from glint@example.com", "553 not yours"}},
		"not to this address":    {func(s *emailtest.Server) { s.Refuse = map[string]string{"RCPT": "550 no such person"} }, nil, []string{"won't send to the address", "550 no such person"}},
		"refused once it's read": {func(s *emailtest.Server) { s.Refuse = map[string]string{".": "554 SendAsDenied\a"} }, nil, []string{"refused the email", "554 SendAsDenied"}},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			server := emailtest.Start(t, func(s *emailtest.Server) {
				s.STARTTLS, s.Auth, s.Username, s.Password = true, "PLAIN", "glint", "hush"
				if tt.server != nil {
					tt.server(s)
				}
			})
			s := toServer(server, STARTTLS)
			s.Username, s.Password, s.patience = "glint", "hush", 500*time.Millisecond
			if tt.smtp != nil {
				tt.smtp(s)
			}
			err := s.Send(t.Context(), hello)
			var why *Problem
			if !errors.As(err, &why) {
				t.Fatalf("got %v", err)
			}
			for _, want := range tt.want {
				if !strings.Contains(why.Error(), want) {
					t.Errorf("got %q, want %q", why, want)
				}
			}
			if strings.ContainsAny(why.Error(), "\a\r\n") || strings.Contains(why.Error(), "hush") {
				t.Errorf("got %q", why)
			}
			if len(server.Taken()) != 0 {
				t.Error("the server took the email")
			}
		})
	}
}

func TestAPasswordIsNeverSentUnencrypted(t *testing.T) {
	server := emailtest.Start(t, func(s *emailtest.Server) { s.Auth = "PLAIN LOGIN" })
	for _, encryption := range []Encryption{None, STARTTLS} {
		s := toServer(server, encryption)
		s.Username, s.Password = "glint", "hush"
		if err := s.Send(t.Context(), hello); err == nil {
			t.Errorf("%s: sent it", encryption)
		}
	}
	if heard := server.Heard(); strings.Contains(heard, "AUTH") {
		t.Fatalf("the server heard %q", heard)
	}
}
