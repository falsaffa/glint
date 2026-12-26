package email

import (
	"cmp"
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"net"
	"net/mail"
	"net/smtp"
	"net/textproto"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
)

// Encryption is how the connection to the mail server is encrypted, as the
// database spells it.
type Encryption string

const (
	// STARTTLS turns encryption on before anything is sent.
	STARTTLS Encryption = "starttls"
	// TLS is encrypted from the start.
	TLS Encryption = "tls"
	// None isn't encrypted, so it never goes with a password.
	None Encryption = "none"
)

const (
	// answerTimeout is how long a server may take to answer at first. One that
	// waits for TLS says nothing, so this is also how long a wrong port takes.
	answerTimeout = 10 * time.Second
	// sendTimeout is how long sending may take in all.
	sendTimeout = 30 * time.Second
)

// SMTP sends email through a mail server.
type SMTP struct {
	Server     string
	Port       int
	Encryption Encryption
	// Username is empty for a server that needs no sign-in.
	Username string
	Password string
	From     mail.Address
	// ReplyTo is where replies go, or nil for From.
	ReplyTo *mail.Address
	// Hello is Glint's own host name, which it greets the server with.
	Hello string

	// roots are the certificate authorities to trust in tests, or nil for the
	// machine's.
	roots *x509.CertPool
	// patience replaces answerTimeout in tests.
	patience time.Duration
}

// Problem is why a mail server didn't take an email, for an Admin to read. It
// never has the password or what the email says.
type Problem struct {
	message string
	err     error
}

func (p *Problem) Error() string { return p.message }
func (p *Problem) Unwrap() error { return p.err }

// problem says what went wrong, and what the server replied, if it did.
func problem(err error, format string, args ...any) error {
	message := fmt.Sprintf(format, args...)
	if said := reply(err); said != "" {
		message += " It replied: " + said
	}
	return &Problem{message: message, err: err}
}

// reply is what the mail server said, on one line, or "" if err isn't its reply.
func reply(err error) string {
	var said *textproto.Error
	if !errors.As(err, &said) {
		return ""
	}
	const most = 300
	text := strings.Join(strings.Fields(strconv.Itoa(said.Code)+" "+said.Msg), " ")
	text = strings.Map(func(r rune) rune {
		if !unicode.IsPrint(r) {
			return -1
		}
		return r
	}, text)
	if runes := []rune(text); len(runes) > most {
		text = string(runes[:most]) + "…"
	}
	return text
}

func replyCode(err error) int {
	var said *textproto.Error
	if errors.As(err, &said) {
		return said.Code
	}
	return 0
}

// Send gives an email to the mail server. An error is a Problem, unless the
// email itself is wrong.
func (s *SMTP) Send(ctx context.Context, m Message) error {
	if s.Encryption == None && s.Username != "" {
		return errors.New("a password can't be sent without encryption")
	}
	body, err := compose(s.From, s.ReplyTo, m)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, sendTimeout)
	defer cancel()
	deadline, _ := ctx.Deadline()

	client, err := s.connect(ctx)
	if err != nil {
		return err
	}
	defer client.Close()
	client.conn.SetDeadline(deadline)

	if s.Username != "" {
		if ok, _ := client.Extension("AUTH"); !ok {
			return problem(nil, "The mail server doesn't take a username and password on port %d. Check the port, or leave both empty.", s.Port)
		}
		if err := client.Auth(&credentials{username: s.Username, password: s.Password}); err != nil {
			switch {
			case errors.Is(err, errNoWayToSignIn):
				return problem(err, "The mail server only offers ways to sign in that Glint doesn't have. It needs PLAIN or LOGIN.")
			case replyCode(err) == 535:
				return problem(err, "The mail server refused the username or password.")
			case replyCode(err) != 0:
				return problem(err, "The mail server didn't let Glint sign in.")
			}
			return broke(err)
		}
	}
	if err := client.Mail(s.From.Address); err != nil {
		switch replyCode(err) {
		case 0:
			return broke(err)
		case 530:
			return problem(err, "The mail server needs a username and password.")
		}
		return problem(err, "The mail server won't send from %s.", s.From.Address)
	}
	if err := client.Rcpt(m.To.Address); err != nil {
		switch replyCode(err) {
		case 0:
			return broke(err)
		case 530:
			return problem(err, "The mail server needs a username and password.")
		}
		return problem(err, "The mail server won't send to the address the email is for.")
	}
	w, err := client.Data()
	if err == nil {
		// The server takes or refuses the email when it ends.
		if _, err = w.Write(body); err == nil {
			err = w.Close()
		}
	}
	if err != nil {
		if replyCode(err) == 0 {
			return broke(err)
		}
		return problem(err, "The mail server refused the email. It may not let this account send from %s.", s.From.Address)
	}
	// The server has the email now, so it was sent however this ends.
	client.Quit()
	return nil
}

func broke(err error) error {
	return problem(err, "The connection to the mail server broke before it took the email.")
}

// connection is a client that has greeted the server, with encryption on.
type connection struct {
	*smtp.Client
	conn net.Conn
}

func (s *SMTP) connect(ctx context.Context) (*connection, error) {
	patience := cmp.Or(s.patience, answerTimeout)
	dialer := &net.Dialer{Timeout: patience}
	conn, err := dialer.DialContext(ctx, "tcp", net.JoinHostPort(s.Server, strconv.Itoa(s.Port)))
	if err != nil {
		var unknown *net.DNSError
		if errors.As(err, &unknown) && unknown.IsNotFound {
			return nil, problem(err, "Glint can't find a server called %s. Check its name.", s.Server)
		}
		return nil, problem(err, "Glint can't reach %s on port %d. Check the server and port, and that Glint's network allows it.", s.Server, s.Port)
	}
	conn.SetDeadline(time.Now().Add(patience))
	config := &tls.Config{ServerName: s.Server, MinVersion: tls.VersionTLS12, RootCAs: s.roots}
	if s.Encryption == TLS {
		secured := tls.Client(conn, config)
		if err := secured.HandshakeContext(ctx); err != nil {
			conn.Close()
			var notTLS tls.RecordHeaderError
			if errors.As(err, &notTLS) {
				return nil, problem(err, "The mail server doesn't start with TLS on port %d. Choose STARTTLS, which usually has port 587.", s.Port)
			}
			return nil, s.untrusted(err)
		}
		conn = secured
	}
	client, err := smtp.NewClient(conn, s.Server)
	if err != nil {
		conn.Close()
		if replyCode(err) != 0 {
			return nil, problem(err, "The mail server turned Glint away.")
		}
		if s.Encryption == TLS {
			return nil, problem(err, "%s didn't answer as a mail server on port %d. Check the server and port.", s.Server, s.Port)
		}
		return nil, problem(err, "%s didn't answer as a mail server on port %d. If the port is for TLS, as 465 is, choose TLS.", s.Server, s.Port)
	}
	if err := client.Hello(cmp.Or(s.Hello, "localhost")); err != nil {
		client.Close()
		if replyCode(err) != 0 {
			return nil, problem(err, "The mail server turned Glint away.")
		}
		return nil, broke(err)
	}
	if s.Encryption == STARTTLS {
		if ok, _ := client.Extension("STARTTLS"); !ok {
			client.Close()
			return nil, problem(nil, "The mail server doesn't offer STARTTLS on port %d, so email would go unencrypted. Choose TLS, which usually has port 465, or another port.", s.Port)
		}
		if err := client.StartTLS(config); err != nil {
			client.Close()
			return nil, s.untrusted(err)
		}
	}
	return &connection{Client: client, conn: conn}, nil
}

// untrusted says why TLS didn't start.
func (s *SMTP) untrusted(err error) error {
	var invalid *tls.CertificateVerificationError
	if errors.As(err, &invalid) {
		return problem(err, "The mail server's certificate isn't valid for %s, so Glint sent nothing: %s.",
			s.Server, strings.TrimPrefix(invalid.Err.Error(), "x509: "))
	}
	return problem(err, "Glint and the mail server couldn't agree on encryption on port %d. Check the encryption and port.", s.Port)
}

var errNoWayToSignIn = errors.New("the server offers neither PLAIN nor LOGIN")

// credentials signs in with PLAIN, or with LOGIN on servers without it, which
// net/smtp doesn't have.
type credentials struct {
	username, password string
	// answers are what's left to give for LOGIN, which asks for the username
	// and then the password, in words that differ between servers.
	answers []string
}

func (c *credentials) Start(server *smtp.ServerInfo) (string, []byte, error) {
	// Checked before too, but this is where the password would leave.
	if !server.TLS {
		return "", nil, errors.New("the connection isn't encrypted")
	}
	offers := func(way string) bool {
		return slices.ContainsFunc(server.Auth, func(offered string) bool { return strings.EqualFold(offered, way) })
	}
	switch {
	case offers("PLAIN"):
		return "PLAIN", []byte("\x00" + c.username + "\x00" + c.password), nil
	case offers("LOGIN"):
		c.answers = []string{c.username, c.password}
		return "LOGIN", nil, nil
	}
	return "", nil, errNoWayToSignIn
}

func (c *credentials) Next(_ []byte, more bool) ([]byte, error) {
	if !more {
		return nil, nil
	}
	if len(c.answers) == 0 {
		return nil, errors.New("the server asked for more than a username and password")
	}
	answer := c.answers[0]
	c.answers = c.answers[1:]
	return []byte(answer), nil
}
