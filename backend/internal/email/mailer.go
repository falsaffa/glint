package email

import (
	"context"
	"crypto/x509"
	"errors"
	"log/slog"
	"net/url"
)

// Mailer sends email with the settings as they are at the time.
type Mailer struct {
	store *Store
	// log takes emails while email isn't set up, for development, or is nil.
	log   Sender
	hello string
	roots *x509.CertPool
}

// NewMailer sends email from the Glint at base. With logged, emails go to the
// log until email is set up.
func NewMailer(store *Store, base *url.URL, logged bool) *Mailer {
	m := &Mailer{store: store, hello: base.Hostname()}
	if logged {
		m.log = Log{}
	}
	return m
}

// IsSetUp is whether Send has somewhere to send email.
func (m *Mailer) IsSetUp(ctx context.Context) (bool, error) {
	_, err := m.store.Get(ctx)
	if errors.Is(err, ErrNotSetUp) {
		return m.log != nil, nil
	}
	return err == nil, err
}

// Send sends an email, or fails with ErrNotSetUp if there's nowhere to send
// it. Settings › Email shows how it ended.
func (m *Mailer) Send(ctx context.Context, message Message) error {
	// Someone who closes the page still wants the email they asked for.
	ctx = context.WithoutCancel(ctx)
	settings, password, err := m.store.withPassword(ctx)
	switch {
	case errors.Is(err, ErrNotSetUp):
		if m.log != nil {
			return m.log.Send(ctx, message)
		}
		return err
	case err == nil:
		err = m.try(ctx, settings, password, message)
	}
	var why *Problem
	if err != nil && !errors.As(err, &why) {
		return err
	}
	said := ""
	if why != nil {
		said = why.Error()
	}
	if noteErr := m.store.ended(ctx, settings, said); noteErr != nil {
		slog.Error("email", "error", noteErr)
	}
	return err
}

// try sends an email with settings that may not be saved.
func (m *Mailer) try(ctx context.Context, settings Settings, password string, message Message) error {
	server := settings.smtp(password, m.hello)
	server.roots = m.roots
	return server.Send(ctx, message)
}
