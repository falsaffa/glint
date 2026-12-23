package settings

import (
	"context"
	htmltemplate "html/template"
	"net/mail"
	"strings"
	texttemplate "text/template"

	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/email"
)

// The invitation email. html/template escapes the names and the link, so
// neither can add markup.
var (
	invitationText = texttemplate.Must(texttemplate.New("text").Parse(`Hi {{.Name}},

{{if .InvitedBy}}{{.InvitedBy}} invited you{{else}}You're invited{{end}} to use Glint, your team's analytics.

Open this link to set up your account. It works for 7 days.

{{.Link}}

If you weren't expecting this, you can ignore it.
`))
	invitationHTML = htmltemplate.Must(htmltemplate.New("html").Parse(`<!DOCTYPE html>
<html>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #212529; line-height: 1.5;">
<p>Hi {{.Name}},</p>
<p>{{if .InvitedBy}}{{.InvitedBy}} invited you{{else}}You're invited{{end}} to use Glint, your team's analytics.</p>
<p><a href="{{.Link}}" style="display: inline-block; padding: 10px 18px; background: #228be6; color: #ffffff; border-radius: 4px; text-decoration: none;">Set up your account</a></p>
<p style="color: #868e96;">The link works for 7 days. If you weren't expecting this, you can ignore it.</p>
</body>
</html>
`))
)

type invitationEmail struct {
	Name      string
	InvitedBy string
	Link      string
}

func (s *Service) sendInvitation(ctx context.Context, i Invitation, token string) error {
	data := invitationEmail{Name: i.Name, InvitedBy: auth.CurrentUser(ctx).Name, Link: s.link(token)}
	var text, html strings.Builder
	if err := invitationText.Execute(&text, data); err != nil {
		return err
	}
	if err := invitationHTML.Execute(&html, data); err != nil {
		return err
	}
	return s.Email.Send(ctx, email.Message{
		To:      mail.Address{Name: i.Name, Address: i.Email},
		Subject: "You're invited to Glint",
		Text:    text.String(),
		HTML:    html.String(),
	})
}

// The email with a sign-in link. It says who made it, so someone who didn't
// ask for one knows to tell them.
var (
	signInLinkText = texttemplate.Must(texttemplate.New("text").Parse(`Hi {{.Name}},

{{if .MadeBy}}{{.MadeBy}} made{{else}}Whoever runs Glint made{{end}} a link for you to add a new way to sign in to Glint, such as a passkey. Your other ways to sign in keep working.

{{.Link}}

It works once, for 24 hours. If you didn't ask for it, tell {{if .MadeBy}}{{.MadeBy}}{{else}}an admin{{end}}.
`))
	signInLinkHTML = htmltemplate.Must(htmltemplate.New("html").Parse(`<!DOCTYPE html>
<html>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #212529; line-height: 1.5;">
<p>Hi {{.Name}},</p>
<p>{{if .MadeBy}}{{.MadeBy}} made{{else}}Whoever runs Glint made{{end}} a link for you to add a new way to sign in to Glint, such as a passkey. Your other ways to sign in keep working.</p>
<p><a href="{{.Link}}" style="display: inline-block; padding: 10px 18px; background: #228be6; color: #ffffff; border-radius: 4px; text-decoration: none;">Add a way to sign in</a></p>
<p style="color: #868e96;">The link works once, for 24 hours. If you didn't ask for it, tell {{if .MadeBy}}{{.MadeBy}}{{else}}an admin{{end}}.</p>
</body>
</html>
`))
)

type signInLinkEmail struct {
	Name   string
	MadeBy string
	Link   string
}

// SendSignInLink emails someone their sign-in link. madeBy is the name of the
// admin who made it, or "" for the glint command.
func (s *Service) SendSignInLink(ctx context.Context, to mail.Address, madeBy, link string) error {
	data := signInLinkEmail{Name: to.Name, MadeBy: madeBy, Link: link}
	var text, html strings.Builder
	if err := signInLinkText.Execute(&text, data); err != nil {
		return err
	}
	if err := signInLinkHTML.Execute(&html, data); err != nil {
		return err
	}
	return s.Email.Send(ctx, email.Message{To: to, Subject: "A link to sign in to Glint", Text: text.String(), HTML: html.String()})
}
