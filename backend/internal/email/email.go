// Package email sends Glint's email through the mail server that Admins set up
// in Settings › Email, or writes it to the log in development. See
// docs/specs/20261226125459-email.md.
package email

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime"
	"mime/multipart"
	"mime/quotedprintable"
	"net/mail"
	"net/textproto"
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

// compose writes a message with plain text and HTML parts.
func compose(from mail.Address, replyTo *mail.Address, m Message) ([]byte, error) {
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
	if replyTo != nil {
		headers = append(headers, "Reply-To: "+replyTo.String())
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
