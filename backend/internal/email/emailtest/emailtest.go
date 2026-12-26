// Package emailtest is a mail server for tests.
package emailtest

import (
	"bufio"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"net"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
)

// Server is a mail server on this computer.
type Server struct {
	// Port is where it listens, on 127.0.0.1.
	Port int
	// Roots trust its certificate, which is for 127.0.0.1 and example.com.
	Roots *x509.CertPool
	// TLS has it start with TLS, and STARTTLS offer to turn it on.
	TLS, STARTTLS bool
	// Auth is the ways to sign in it offers, such as "PLAIN LOGIN".
	Auth               string
	Username, Password string
	// Refuse has what it replies to a command, such as MAIL, in place of
	// accepting it. The end of the email is ".".
	Refuse map[string]string
	// Silent has it accept connections and say nothing.
	Silent bool

	config *tls.Config
	mu     sync.Mutex
	taken  []Email
	heard  []string
}

// Email is one the server took.
type Email struct {
	From, To string
	// Data is all of it, headers too.
	Data string
	// SignedIn is who sent it, if they signed in, and Encrypted whether it
	// came over TLS.
	SignedIn  string
	Encrypted bool
}

// Start starts a server that takes anything, without encryption, unless setUp
// changes that.
func Start(t *testing.T, setUp ...func(*Server)) *Server {
	t.Helper()
	// It has a certificate for tests.
	web := httptest.NewUnstartedServer(nil)
	web.StartTLS()
	defer web.Close()
	s := &Server{Roots: x509.NewCertPool(), config: &tls.Config{Certificates: web.TLS.Certificates}}
	s.Roots.AddCert(web.Certificate())

	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { listener.Close() })
	s.Port = listener.Addr().(*net.TCPAddr).Port
	for _, change := range setUp {
		change(s)
	}
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			t.Cleanup(func() { conn.Close() })
			go s.serve(conn)
		}
	}()
	return s
}

// SetPassword changes the password it takes.
func (s *Server) SetPassword(password string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.Password = password
}

func (s *Server) knows(username, password string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return username == s.Username && password == s.Password
}

// Taken are the emails so far.
func (s *Server) Taken() []Email {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]Email(nil), s.taken...)
}

// Heard is every line it was told, other than emails themselves.
func (s *Server) Heard() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return strings.Join(s.heard, "\n")
}

func (s *Server) serve(conn net.Conn) {
	defer func() { conn.Close() }()
	if s.Silent {
		// Until the other side gives up.
		conn.Read(make([]byte, 1))
		return
	}
	encrypted := s.TLS
	if s.TLS {
		conn = tls.Server(conn, s.config)
	}
	in := bufio.NewReader(conn)
	say := func(line string) { conn.Write([]byte(line + "\r\n")) }
	hear := func() (string, bool) {
		line, err := in.ReadString('\n')
		line = strings.TrimRight(line, "\r\n")
		if err == nil {
			s.mu.Lock()
			s.heard = append(s.heard, line)
			s.mu.Unlock()
		}
		return line, err == nil
	}
	decoded := func(value string) string {
		text, _ := base64.StdEncoding.DecodeString(value)
		return string(text)
	}
	var email Email
	say("220 mail.example.com ready")
	for {
		line, ok := hear()
		if !ok {
			return
		}
		verb, rest, _ := strings.Cut(line, " ")
		verb = strings.ToUpper(verb)
		if refusal := s.Refuse[verb]; refusal != "" {
			say(refusal)
			continue
		}
		switch verb {
		case "EHLO":
			say("250-mail.example.com")
			if s.STARTTLS && !encrypted {
				say("250-STARTTLS")
			}
			if s.Auth != "" {
				say("250-AUTH " + s.Auth)
			}
			say("250 8BITMIME")
		case "STARTTLS":
			say("220 go ahead")
			conn = tls.Server(conn, s.config)
			in = bufio.NewReader(conn)
			encrypted = true
		case "AUTH":
			way, first, _ := strings.Cut(rest, " ")
			var username, password string
			if way == "PLAIN" {
				if parts := strings.Split(decoded(first), "\x00"); len(parts) == 3 {
					username, password = parts[1], parts[2]
				}
			} else {
				say("334 " + base64.StdEncoding.EncodeToString([]byte("Username:")))
				line, _ := hear()
				username = decoded(line)
				say("334 " + base64.StdEncoding.EncodeToString([]byte("Password:")))
				line, _ = hear()
				password = decoded(line)
			}
			if !s.knows(username, password) {
				say("535-5.7.8 Username and Password not accepted.")
				say("535 5.7.8 See https://mail.example.com/help")
				continue
			}
			email.SignedIn = username
			say("235 welcome")
		case "MAIL", "RCPT":
			_, address, _ := strings.Cut(rest, "<")
			address, _, _ = strings.Cut(address, ">")
			if verb == "MAIL" {
				email.From = address
			} else {
				email.To = address
			}
			say("250 ok")
		case "DATA":
			say("354 go ahead")
			var data strings.Builder
			for {
				line, err := in.ReadString('\n')
				if err != nil {
					return
				}
				if line == ".\r\n" {
					break
				}
				data.WriteString(strings.TrimPrefix(line, "."))
			}
			if refusal := s.Refuse["."]; refusal != "" {
				say(refusal)
				continue
			}
			email.Data, email.Encrypted = data.String(), encrypted
			s.mu.Lock()
			s.taken = append(s.taken, email)
			s.mu.Unlock()
			say("250 taken")
		case "QUIT":
			say("221 bye")
			return
		default:
			say("502 " + strconv.Quote(verb) + " isn't known")
		}
	}
}
