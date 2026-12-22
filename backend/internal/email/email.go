// Package email sends Glint's email, or writes it to the log in development.
package email

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime"
	"mime/multipart"
	"mime/quotedprintable"
	"net"
	"net/mail"
	"net/smtp"
	"net/textproto"
	"net/url"
	"os"
	"strings"
	"time"
)

// Message is an email to one person. HTML must come from a template that
// escapes what it's given.
type Message struct {
	To      mail.Address
	Subject string
	Text    string
	HTML    string
}

// Sender sends email.
type Sender interface {
	Send(ctx context.Context, m Message) error
}

// Log writes each email to the terminal instead of sending it, for
// development. The text goes out as it is, line by line, rather than as one
// quoted log value: there a link runs on into the escaped line breaks after it,
// and a click opens the wrong address.
type Log struct {
	// Out is where emails go. Nil means standard error, with Glint's other output.
	Out io.Writer
}

func (l Log) Send(_ context.Context, m Message) error {
	slog.Info("email written below instead of sent, since GLINT_EMAIL=log", "to", m.To.String(), "subject", m.Subject)
	out := l.Out
	if out == nil {
		out = os.Stderr
	}
	rule := strings.Repeat("─", 60)
	_, err := fmt.Fprintf(out, "%s\nTo: %s\nSubject: %s\n\n%s\n%s\n", rule, m.To.String(), m.Subject, strings.TrimRight(m.Text, "\n"), rule)
	return err
}

// SMTP sends email through a mail server.
type SMTP struct {
	// Host and Port are the server's address.
	Host string
	Port string
	// Implicit is true for smtps://, which uses TLS from the start. Otherwise
	// the server must offer STARTTLS.
	Implicit bool
	Username string
	Password string
	From     mail.Address
}

// Parse reads GLINT_EMAIL. "log" writes email to the log, an smtp:// or
// smtps:// URL sends it, and "" means Glint sends no email, which is a nil
// Sender. The password and the From address come separately.
func Parse(value, password, from string) (Sender, error) {
	switch value {
	case "":
		return nil, nil
	case "log":
		return Log{}, nil
	}
	u, err := url.Parse(value)
	if err != nil || (u.Scheme != "smtp" && u.Scheme != "smtps") || u.Hostname() == "" {
		return nil, errors.New("GLINT_EMAIL must be log, or an smtp:// or smtps:// URL such as smtps://user@mail.example.com:465")
	}
	if _, set := u.User.Password(); set {
		return nil, errors.New("GLINT_EMAIL must not hold the password: put it in GLINT_EMAIL_PASSWORD")
	}
	sender, err := mail.ParseAddress(from)
	if err != nil {
		return nil, errors.New("GLINT_EMAIL_FROM must be the address Glint's email comes from, such as Glint <glint@example.com>")
	}
	s := &SMTP{Host: u.Hostname(), Port: u.Port(), Implicit: u.Scheme == "smtps", Username: u.User.Username(), Password: password, From: *sender}
	if s.Port == "" {
		s.Port = "587"
		if s.Implicit {
			s.Port = "465"
		}
	}
	return s, nil
}

func (s *SMTP) Send(ctx context.Context, m Message) error {
	body, err := compose(s.From, m)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	dialer := &net.Dialer{}
	conn, err := dialer.DialContext(ctx, "tcp", net.JoinHostPort(s.Host, s.Port))
	if err != nil {
		return fmt.Errorf("connect to the mail server: %w", err)
	}
	defer conn.Close()
	if deadline, ok := ctx.Deadline(); ok {
		conn.SetDeadline(deadline)
	}
	tlsConfig := &tls.Config{ServerName: s.Host, MinVersion: tls.VersionTLS12}
	if s.Implicit {
		conn = tls.Client(conn, tlsConfig)
	}
	client, err := smtp.NewClient(conn, s.Host)
	if err != nil {
		return fmt.Errorf("talk to the mail server: %w", err)
	}
	defer client.Close()
	if !s.Implicit {
		if ok, _ := client.Extension("STARTTLS"); !ok {
			return errors.New("the mail server doesn't offer STARTTLS, so email would go unencrypted: use smtps:// or a server that does")
		}
		if err := client.StartTLS(tlsConfig); err != nil {
			return fmt.Errorf("start TLS with the mail server: %w", err)
		}
	}
	if s.Username != "" {
		if err := client.Auth(smtp.PlainAuth("", s.Username, s.Password, s.Host)); err != nil {
			return fmt.Errorf("sign in to the mail server: %w", err)
		}
	}
	if err := client.Mail(s.From.Address); err != nil {
		return fmt.Errorf("send email: %w", err)
	}
	if err := client.Rcpt(m.To.Address); err != nil {
		return fmt.Errorf("send email: %w", err)
	}
	w, err := client.Data()
	if err != nil {
		return fmt.Errorf("send email: %w", err)
	}
	if _, err := w.Write(body); err != nil {
		return fmt.Errorf("send email: %w", err)
	}
	if err := w.Close(); err != nil {
		return fmt.Errorf("send email: %w", err)
	}
	return client.Quit()
}

// compose writes a message with plain text and HTML parts.
func compose(from mail.Address, m Message) ([]byte, error) {
	var buf bytes.Buffer
	parts := multipart.NewWriter(&buf)
	domain := "glint"
	if _, d, ok := strings.Cut(from.Address, "@"); ok {
		domain = d
	}
	headers := []string{
		"From: " + from.String(),
		"To: " + m.To.String(),
		"Subject: " + mime.QEncoding.Encode("utf-8", m.Subject),
		"Date: " + time.Now().Format(time.RFC1123Z),
		"Message-ID: <" + strings.ToLower(rand.Text()) + "@" + domain + ">",
		"MIME-Version: 1.0",
		"Content-Type: multipart/alternative; boundary=" + parts.Boundary(),
	}
	for _, h := range headers {
		if strings.ContainsAny(h, "\r\n") {
			return nil, errors.New("an email header holds a line break")
		}
	}
	// The multipart writer writes nothing until its first part.
	buf.WriteString(strings.Join(headers, "\r\n") + "\r\n\r\n")
	for _, part := range []struct{ kind, content string }{{"text/plain", m.Text}, {"text/html", m.HTML}} {
		w, err := parts.CreatePart(textproto.MIMEHeader{
			"Content-Type":              {part.kind + "; charset=utf-8"},
			"Content-Transfer-Encoding": {"quoted-printable"},
		})
		if err != nil {
			return nil, err
		}
		q := quotedprintable.NewWriter(w)
		if _, err := q.Write([]byte(part.content)); err != nil {
			return nil, err
		}
		if err := q.Close(); err != nil {
			return nil, err
		}
	}
	if err := parts.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}
