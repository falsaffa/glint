// Package postgres reads customers' Postgres databases for package source.
//
// Each operation opens its own connection and closes it afterwards, so session
// state can't leak from one user's query into another's.
package postgres

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"net"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgconn/ctxwatch"

	"github.com/falsaffa/glint/backend/internal/source"
)

const (
	connectTimeout    = 10 * time.Second
	minimumVersion    = 14
	closeTimeout      = 5 * time.Second
	cancelGracePeriod = 5 * time.Second
)

// Config says how to reach a Postgres database. It is a source.Database.
type Config struct {
	Host     string
	Port     uint16
	Database string
	Username string
	Password string
	// SSLMode is disable, prefer, require, or verify-full, as in libpq.
	SSLMode string
}

// connect opens a connection. maxMessage caps the size of a single row, and
// zero means no cap.
func connect(ctx context.Context, cfg Config, maxMessage int) (*pgx.Conn, error) {
	address := url.URL{
		Scheme:   "postgres",
		User:     url.UserPassword(cfg.Username, cfg.Password),
		Host:     net.JoinHostPort(cfg.Host, strconv.Itoa(int(cfg.Port))),
		Path:     "/" + cfg.Database,
		RawQuery: url.Values{"sslmode": {cfg.SSLMode}}.Encode(),
	}
	parsed, err := pgx.ParseConfig(address.String())
	if err != nil {
		// The parser's error can quote the address, so it isn't passed on.
		return nil, source.NewConnectError("These connection details aren't valid.", nil)
	}
	// The parser fills gaps from PG* variables and password files, which belong
	// to Glint's own environment and must not reach a customer's server.
	parsed.Password = cfg.Password
	parsed.RuntimeParams = map[string]string{"application_name": "glint"}
	parsed.ConnectTimeout = connectTimeout
	parsed.MaxProtocolMessageBodyLen = maxMessage
	// Cancelling a context asks the server to stop, rather than only hanging up.
	parsed.BuildContextWatcherHandler = func(conn *pgconn.PgConn) ctxwatch.Handler {
		return &pgconn.CancelRequestContextWatcherHandler{Conn: conn, DeadlineDelay: cancelGracePeriod}
	}

	connectCtx, cancel := context.WithTimeout(ctx, connectTimeout)
	defer cancel()
	conn, err := pgx.ConnectConfig(connectCtx, parsed)
	if err != nil {
		return nil, explain(cfg, err)
	}
	return conn, nil
}

// closeConn hangs up even if the operation's context has ended.
func closeConn(conn *pgx.Conn) {
	ctx, cancel := context.WithTimeout(context.Background(), closeTimeout)
	defer cancel()
	conn.Close(ctx)
}

func explain(cfg Config, err error) error {
	say := func(format string, args ...any) error {
		return source.NewConnectError(fmt.Sprintf(format, args...), err)
	}

	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) {
		switch pgErr.Code {
		case "28P01":
			return say("The username or password is wrong.")
		case "28000":
			return say("The server refused this user: %s", pgErr.Message)
		case "3D000":
			return say("There is no database named %q on this server.", cfg.Database)
		}
		return say("The server refused the connection: %s", pgErr.Message)
	}

	var (
		unknownAuthority x509.UnknownAuthorityError
		wrongHost        x509.HostnameError
		invalidCert      x509.CertificateInvalidError
		verification     *tls.CertificateVerificationError
		record           tls.RecordHeaderError
	)
	switch {
	case strings.Contains(err.Error(), "server refused TLS connection"):
		return say("SSL failed: the server doesn't support SSL. Choose a different SSL mode, or turn on SSL on the server.")
	case errors.As(err, &unknownAuthority), errors.As(err, &wrongHost), errors.As(err, &invalidCert),
		errors.As(err, &verification):
		return say("SSL failed: the server's certificate couldn't be verified.")
	case errors.As(err, &record), strings.Contains(err.Error(), "tls: "):
		return say("SSL failed: Glint and the server couldn't agree on a secure connection.")
	}

	var dns *net.DNSError
	if errors.As(err, &dns) {
		return say("Can't find the host %q. Check the spelling.", cfg.Host)
	}
	return say("Can't reach %s on port %d. Check the host and port, and that the server accepts connections from Glint.", cfg.Host, cfg.Port)
}

// Test connects and checks that Glint supports the server. It reports whether
// the user is able to change data, which is worth warning about.
func (cfg Config) Test(ctx context.Context) (report source.Report, err error) {
	ctx, cancel := context.WithTimeout(ctx, 2*connectTimeout)
	defer cancel()
	conn, err := connect(ctx, cfg, 0)
	if err != nil {
		return report, err
	}
	defer closeConn(conn)

	var version int
	err = conn.QueryRow(ctx, `
		SELECT
			current_setting('server_version_num')::int / 10000,
			current_setting('is_superuser') = 'on' OR EXISTS (
				SELECT FROM pg_catalog.pg_class c
				JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
				WHERE c.relkind IN ('r', 'p')
				AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
				AND pg_catalog.has_table_privilege(c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE')
			)`,
	).Scan(&version, &report.CanWrite)
	if err != nil {
		return report, source.NewConnectError("Glint connected, but couldn't read the server's settings.", err)
	}
	if version < minimumVersion {
		return report, source.NewConnectError(fmt.Sprintf("This server runs Postgres %d. Glint needs version %d or newer.", version, minimumVersion), nil)
	}
	return report, nil
}
