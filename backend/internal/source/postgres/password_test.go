package postgres

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"errors"
	"math/big"
	"net"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgproto3"

	"github.com/falsaffa/glint/backend/internal/source"
)

const secret = "the-real-password"

// A server asks for the password in one of these ways.
const (
	itself = pgproto3.AuthTypeCleartextPassword
	asHash = pgproto3.AuthTypeMD5Password
)

// fakeServer is whoever answers at a connection's address: it speaks enough
// Postgres to ask for the password, and keeps what it's sent.
type fakeServer struct {
	listener net.Listener
	// ssl is nil for a server without SSL.
	ssl  *tls.Config
	asks uint32

	open sync.WaitGroup
	mu   sync.Mutex
	sent []string
}

func startFakeServer(t *testing.T, ssl bool, asks uint32) *fakeServer {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	s := &fakeServer{listener: listener, asks: asks}
	if ssl {
		s.ssl = &tls.Config{Certificates: []tls.Certificate{selfSigned(t)}}
	}
	s.open.Go(func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			s.open.Go(func() { s.answer(conn) })
		}
	})
	t.Cleanup(func() { s.received() })
	return s
}

// received is every answer to the server's question, once Glint has hung up.
func (s *fakeServer) received() []string {
	s.listener.Close()
	s.open.Wait()
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.sent
}

func (s *fakeServer) answer(conn net.Conn) {
	defer func() { conn.Close() }()
	conn.SetDeadline(time.Now().Add(10 * time.Second))

	backend := pgproto3.NewBackend(conn, conn)
	first, err := backend.ReceiveStartupMessage()
	if err != nil {
		return
	}
	if _, wantsSSL := first.(*pgproto3.SSLRequest); wantsSSL {
		if s.ssl == nil {
			conn.Write([]byte{'N'})
		} else {
			conn.Write([]byte{'S'})
			conn = tls.Server(conn, s.ssl)
			backend = pgproto3.NewBackend(conn, conn)
		}
		if _, err := backend.ReceiveStartupMessage(); err != nil {
			return
		}
	}

	if s.asks == itself {
		backend.Send(&pgproto3.AuthenticationCleartextPassword{})
	} else {
		backend.Send(&pgproto3.AuthenticationMD5Password{Salt: [4]byte{1, 2, 3, 4}})
	}
	if backend.SetAuthType(s.asks) != nil || backend.Flush() != nil {
		return
	}
	for {
		message, err := backend.Receive()
		if err != nil {
			return
		}
		if password, ok := message.(*pgproto3.PasswordMessage); ok {
			s.mu.Lock()
			s.sent = append(s.sent, password.Password)
			s.mu.Unlock()
			backend.Send(&pgproto3.ErrorResponse{Severity: "FATAL", Code: "28P01", Message: "password authentication failed"})
			backend.Flush()
			return
		}
	}
}

func (s *fakeServer) config(sslMode string) Config {
	address := s.listener.Addr().(*net.TCPAddr)
	return Config{
		Host: "127.0.0.1", Port: uint16(address.Port), Database: "shop",
		Username: "glint_reader", Password: secret, SSLMode: sslMode, MaxQueries: 1,
	}
}

func selfSigned(t *testing.T) tls.Certificate {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	template := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "127.0.0.1"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
		IPAddresses:  []net.IP{net.ParseIP("127.0.0.1")},
	}
	der, err := x509.CreateCertificate(rand.Reader, template, template, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}
}

func connectError(t *testing.T, err error) string {
	t.Helper()
	var failed *source.ConnectError
	if !errors.As(err, &failed) {
		t.Fatalf("got %v, want a ConnectError", err)
	}
	return failed.Error()
}

// Whoever answers at the address can ask for the password itself. In no mode
// does Glint know who that is without checking a certificate, so it must hang
// up without answering, and say what to do.
func TestThePasswordItselfIsNotSentToAServerNobodyChecked(t *testing.T) {
	for name, tc := range map[string]struct {
		sslMode string
		ssl     bool
	}{
		"no SSL":                         {"disable", false},
		"prefer, and the server has SSL": {"prefer", true},
		// What someone in between answers to have SSL left off.
		"prefer, and the server says it has none": {"prefer", false},
		"require": {"require", true},
	} {
		t.Run(name, func(t *testing.T) {
			server := startFakeServer(t, tc.ssl, itself)
			_, err := server.config(tc.sslMode).Test(context.Background())

			message := connectError(t, err)
			for _, want := range []string{"asks for the password itself", "Choose Verify for SSL", "scram-sha-256"} {
				if !strings.Contains(message, want) {
					t.Errorf("the error is %q, which doesn't say %q", message, want)
				}
			}
			if sent := server.received(); len(sent) > 0 {
				t.Errorf("Glint answered %q to a server it hadn't checked", sent)
			}
		})
	}
}

// Verify gives up on a certificate it can't check before any question of
// passwords.
func TestVerifySendsNothingToACertificateItCannotCheck(t *testing.T) {
	server := startFakeServer(t, true, itself)
	_, err := server.config(verified).Test(context.Background())

	if message := connectError(t, err); !strings.Contains(message, "certificate couldn't be verified") {
		t.Errorf("the error is %q, want one about the certificate", message)
	}
	if sent := server.received(); len(sent) > 0 {
		t.Errorf("Glint answered %q to a server whose certificate it couldn't check", sent)
	}
}

// Postgres 10 to 13 ask for an MD5 hash unless told otherwise, and that must
// go on working in every mode: only the password itself is held back.
func TestAHashOfThePasswordIsStillSent(t *testing.T) {
	for _, sslMode := range []string{"disable", "prefer", "require"} {
		t.Run(sslMode, func(t *testing.T) {
			server := startFakeServer(t, sslMode != "disable", asHash)
			_, err := server.config(sslMode).Test(context.Background())

			// The made-up server turns everyone away, having seen the hash.
			if message := connectError(t, err); message != "The username or password is wrong." {
				t.Errorf("the error is %q", message)
			}
			sent := server.received()
			if len(sent) != 1 || !strings.HasPrefix(sent[0], "md5") || strings.Contains(sent[0], secret) {
				t.Errorf("Glint answered %q, want one MD5 hash", sent)
			}
		})
	}
}

// Glint's own environment must not decide what a customer's server may ask.
func TestOnlyVerifyAllowsThePasswordItself(t *testing.T) {
	t.Setenv("PGREQUIREAUTH", "password")
	for sslMode, want := range map[string]string{
		"disable": "!password", "prefer": "!password", "require": "!password", "verify-full": "",
	} {
		parsed, err := settings(Config{Host: "db.example.com", Port: 5432, Database: "shop", Username: "glint_reader", Password: secret, SSLMode: sslMode}, 0)
		if err != nil {
			t.Fatal(err)
		}
		if parsed.RequireAuth != want {
			t.Errorf("in %s, the methods Glint accepts are %q, want %q", sslMode, parsed.RequireAuth, want)
		}
	}
}
