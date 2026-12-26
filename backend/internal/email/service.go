package email

import (
	"context"
	"errors"
	htmltemplate "html/template"
	"log/slog"
	"net"
	"net/mail"
	"net/url"
	"regexp"
	"strings"
	texttemplate "text/template"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/types/known/timestamppb"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/notify"
)

// Service implements EmailService, for Admins.
type Service struct {
	Mailer *Mailer
	// BaseURL is the address people open Glint at.
	BaseURL *url.URL
}

var encryptions = map[glintv1.EmailEncryption]Encryption{
	glintv1.EmailEncryption_EMAIL_ENCRYPTION_STARTTLS: STARTTLS,
	glintv1.EmailEncryption_EMAIL_ENCRYPTION_TLS:      TLS,
	glintv1.EmailEncryption_EMAIL_ENCRYPTION_NONE:     None,
}

func toProto(s Settings) *glintv1.EmailSettings {
	out := &glintv1.EmailSettings{
		Server: s.Server, Port: uint32(s.Port), Username: s.Username,
		FromAddress: s.FromAddress, FromName: s.FromName, ReplyTo: s.ReplyTo,
		LastSentAt: timestamp(s.LastSentAt), Problem: s.Problem, ProblemAt: timestamp(s.ProblemAt),
	}
	for value, name := range encryptions {
		if name == s.Encryption {
			out.Encryption = value
		}
	}
	return out
}

func timestamp(t *time.Time) *timestamppb.Timestamp {
	if t == nil {
		return nil
	}
	return timestamppb.New(*t)
}

func (s *Service) GetEmailSettings(ctx context.Context, _ *connect.Request[glintv1.GetEmailSettingsRequest]) (*connect.Response[glintv1.GetEmailSettingsResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	settings, err := s.Mailer.store.Get(ctx)
	if errors.Is(err, ErrNotSetUp) {
		return connect.NewResponse(&glintv1.GetEmailSettingsResponse{Logged: s.Mailer.log != nil}), nil
	}
	if err != nil {
		return nil, fail("get email settings", err)
	}
	return connect.NewResponse(&glintv1.GetEmailSettingsResponse{Settings: toProto(settings)}), nil
}

// hostName is what a server may be called, other than an IP address.
var hostName = regexp.MustCompile(`^[A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?$`)

func isAddress(value string) bool {
	parsed, err := mail.ParseAddress(value)
	return err == nil && parsed.Address == value && len(value) <= 254
}

// check returns what's wrong with the settings, if anything.
func check(s Settings) string {
	switch {
	case net.ParseIP(s.Server) == nil && (!hostName.MatchString(s.Server) || len(s.Server) > 253):
		return "Enter the mail server's name alone, such as smtp.example.com."
	case s.Port < 1 || s.Port > 65535:
		return "Enter a port from 1 to 65535."
	case s.Encryption == "":
		return "Choose the encryption."
	case s.Encryption == None && s.Username != "":
		return "A password can't be sent without encryption. Choose STARTTLS or TLS, or leave the username empty."
	case len(s.Username) > 500:
		return "The username can be at most 500 characters."
	case !isAddress(s.FromAddress):
		return "Enter the address Glint's email comes from, such as glint@example.com."
	case len([]rune(s.FromName)) > 100:
		return "The From name can be at most 100 characters."
	case s.ReplyTo != "" && !isAddress(s.ReplyTo):
		return "Enter a reply-to address such as help@example.com, or leave it empty."
	}
	return ""
}

// password returns the one to use: the one entered, or the saved one if it's
// for the same server and username.
func (s *Service) password(ctx context.Context, next Settings, entered *string) (string, error) {
	switch {
	case next.Username == "":
		return "", nil
	case entered != nil && len(*entered) > 1000:
		return "", invalid("The password can be at most 1,000 characters.")
	case entered != nil && *entered != "":
		return *entered, nil
	}
	old, saved, err := s.Mailer.store.withPassword(ctx)
	switch {
	case errors.Is(err, ErrNotSetUp) || old.Username == "" && err == nil:
		return "", invalid("Enter the password for this username.")
	case err != nil && !errors.Is(err, errPassword):
		return "", fail("read the email password", err)
	case !old.sameServer(next):
		// Otherwise someone could capture the password by pointing Glint at a
		// server of their own.
		return "", invalid("Enter the password again, because the server, port, encryption, or username changed.")
	case err != nil:
		return "", invalid(err.Error())
	}
	return saved, nil
}

func (s *Service) UpdateEmailSettings(ctx context.Context, req *connect.Request[glintv1.UpdateEmailSettingsRequest]) (*connect.Response[glintv1.UpdateEmailSettingsResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	m := req.Msg
	next := Settings{
		Server: strings.TrimSpace(m.Server), Port: int(m.Port), Encryption: encryptions[m.Encryption],
		Username:    strings.TrimSpace(m.Username),
		FromAddress: strings.TrimSpace(m.FromAddress), FromName: strings.TrimSpace(m.FromName), ReplyTo: strings.TrimSpace(m.ReplyTo),
	}
	if wrong := check(next); wrong != "" {
		return nil, invalid(wrong)
	}
	password, err := s.password(ctx, next, m.Password)
	if err != nil {
		return nil, err
	}
	test, err := s.testEmail(ctx, next.Server)
	if err != nil {
		return nil, err
	}
	if err := s.Mailer.try(ctx, next, password, test); err != nil {
		return nil, unsent("email settings not saved", err)
	}
	user := auth.CurrentUser(ctx)
	saved, err := s.Mailer.store.Save(ctx, notify.Actor{ID: user.ID, Name: user.Name}, next, password, next.Username != "" && m.GetPassword() != "")
	if err != nil {
		return nil, fail("save email settings", err)
	}
	slog.Info("email settings saved", "server", saved.Server, "by", user.ID)
	return connect.NewResponse(&glintv1.UpdateEmailSettingsResponse{Settings: toProto(saved), SentTo: test.To.Address}), nil
}

func (s *Service) SendTestEmail(ctx context.Context, _ *connect.Request[glintv1.SendTestEmailRequest]) (*connect.Response[glintv1.SendTestEmailResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	settings, err := s.Mailer.store.Get(ctx)
	if errors.Is(err, ErrNotSetUp) {
		return nil, auth.Tell(connect.CodeFailedPrecondition, "Email isn't set up any more. Reload the page.")
	}
	if err != nil {
		return nil, fail("send a test email", err)
	}
	test, err := s.testEmail(ctx, settings.Server)
	if err != nil {
		return nil, err
	}
	if err := s.Mailer.Send(ctx, test); err != nil {
		return nil, unsent("test email not sent", err)
	}
	if settings, err = s.Mailer.store.Get(ctx); err != nil {
		return nil, fail("send a test email", err)
	}
	return connect.NewResponse(&glintv1.SendTestEmailResponse{Settings: toProto(settings), SentTo: test.To.Address}), nil
}

func (s *Service) DeleteEmailSettings(ctx context.Context, _ *connect.Request[glintv1.DeleteEmailSettingsRequest]) (*connect.Response[glintv1.DeleteEmailSettingsResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	user := auth.CurrentUser(ctx)
	if err := s.Mailer.store.Delete(ctx, notify.Actor{ID: user.ID, Name: user.Name}); err != nil {
		return nil, fail("remove email settings", err)
	}
	slog.Info("email settings removed", "by", user.ID)
	return connect.NewResponse(&glintv1.DeleteEmailSettingsResponse{}), nil
}

// The test email. html/template escapes the name, so it can't add markup.
var (
	testText = texttemplate.Must(texttemplate.New("text").Parse(`Hi {{.Name}},

This is the test email you sent from Glint. It means that Glint can send email through {{.Server}}, so it can email invitations and sign-in links.

{{.Link}}
`))
	testHTML = htmltemplate.Must(htmltemplate.New("html").Parse(`<!DOCTYPE html>
<html>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #212529; line-height: 1.5;">
<p>Hi {{.Name}},</p>
<p>This is the test email you sent from Glint. It means that Glint can send email through {{.Server}}, so it can email invitations and sign-in links.</p>
<p><a href="{{.Link}}">Email settings</a></p>
</body>
</html>
`))
)

// testEmail is a test for the Admin who asked for it.
func (s *Service) testEmail(ctx context.Context, server string) (Message, error) {
	user := auth.CurrentUser(ctx)
	if user.Email == "" {
		return Message{}, auth.Tell(connect.CodeFailedPrecondition, "Your account has no email address to send a test to.")
	}
	data := struct{ Name, Server, Link string }{user.Name, server, s.BaseURL.JoinPath("settings", "email").String()}
	var text, html strings.Builder
	if err := errors.Join(testText.Execute(&text, data), testHTML.Execute(&html, data)); err != nil {
		return Message{}, fail("write a test email", err)
	}
	return Message{
		To: mail.Address{Name: user.Name, Address: user.Email}, Subject: "Test email from Glint", Text: text.String(), HTML: html.String(),
	}, nil
}

func invalid(message string) error {
	return auth.Tell(connect.CodeInvalidArgument, message)
}

// unsent tells an Admin why their mail server didn't take an email.
func unsent(action string, err error) error {
	var why *Problem
	if !errors.As(err, &why) {
		return fail(action, err)
	}
	slog.Info(action, "problem", why.Error(), "error", why.Unwrap())
	return invalid(why.Error())
}

func fail(action string, err error) error {
	if errors.Is(err, context.Canceled) {
		return auth.Tell(connect.CodeCanceled, "Cancelled.")
	}
	slog.Error("request failed", "action", action, "error", err)
	return auth.Tell(connect.CodeInternal, "Something went wrong in Glint. Try again.")
}
