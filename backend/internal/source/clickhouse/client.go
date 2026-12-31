package clickhouse

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/falsaffa/glint/backend/internal/source"
)

const (
	// connectTimeout is for reaching the server. Its answer can take longer.
	connectTimeout = 10 * time.Second
	// maxMetadata is the most Glint reads of an answer to its own questions,
	// which is far more than the largest schemas need.
	maxMetadata = 256 << 20
	// maxRefusal is room for an error that repeats the longest SQL a few times.
	maxRefusal = 1 << 20
)

// roots are the certificates to trust. Nil means the system's. Only tests
// change it.
var roots *x509.CertPool

// newClient makes a client for one request, as each has a connection of its
// own. It follows no redirects and uses no proxy from Glint's environment, so
// the password goes only to the server that was entered.
func newClient() *http.Client {
	return &http.Client{
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		Transport: &http.Transport{
			DialContext:         (&net.Dialer{Timeout: connectTimeout}).DialContext,
			TLSHandshakeTimeout: connectTimeout,
			TLSClientConfig:     &tls.Config{RootCAs: roots},
			DisableKeepAlives:   true,
		},
	}
}

// refusal is ClickHouse's own answer that it can't do something. Its message
// can quote the SQL, so it isn't in Error, which is logged.
type refusal struct {
	code    int
	message string
}

func (e *refusal) Error() string { return fmt.Sprintf("ClickHouse: code %d", e.code) }

// ClickHouse's codes for what went wrong.
const (
	codeIllegalType     = 43
	codeSyntax          = 62
	codeUnknownDatabase = 81
	codeTimeout         = 159
	codeReadonly        = 164
	codeTooManyQueries  = 202
	codeIntoOutfile     = 358
	codeSignIn          = 516
	codeRequest         = 1000
	// CodeNotInEnum is for a text that isn't one of an enum's, as a QueryError has it.
	CodeNotInEnum = "691"
)

var (
	// errNotClickHouse is an answer from something else, or from a port of
	// ClickHouse's that isn't for HTTP. What it said must never be shown, since
	// anyone who can add a connection could then read servers inside the network.
	errNotClickHouse = errors.New("the answer isn't from ClickHouse")
	// errNotReady is an answer from something in front of ClickHouse.
	errNotReady = errors.New("ClickHouse isn't ready")
)

// send runs one statement, and returns ClickHouse's answer for the caller to
// read and close. A statement that ClickHouse refuses is a refusal.
//
// The setting readonly=1 refuses writes, and reading from other servers and
// files. A user whose profile has readonly=2 can't be given 1, so for them it's
// 2, which refuses writes but not all of the rest.
func (cfg Config) send(ctx context.Context, sql string, params map[string]string, settings url.Values) (*http.Response, error) {
	res, err := cfg.sendAs(ctx, "1", sql, params, settings)
	var refused *refusal
	if errors.As(err, &refused) && refused.code == codeReadonly && strings.Contains(refused.message, "Cannot modify 'readonly'") {
		return cfg.sendAs(ctx, "2", sql, params, settings)
	}
	return res, err
}

func (cfg Config) sendAs(ctx context.Context, readonly, sql string, params map[string]string, settings url.Values) (*http.Response, error) {
	query := url.Values{}
	for name, values := range settings {
		query[name] = values
	}
	// These come last, so that nothing a query sets for itself replaces them.
	for name, value := range map[string]string{
		"readonly": readonly,
		"database": cfg.Database,
		// The status is then sure: without it, an error can come after the
		// first rows, as part of a result that looks like it worked.
		"wait_end_of_query": "1",
		// Hanging up stops the query, rather than only ignoring its result.
		"cancel_http_readonly_queries_on_client_close": "1",
		"default_format": "JSONCompact",
		"log_comment":    "glint",
	} {
		query.Set(name, value)
	}
	// The SQL and filters' values go in the body, since proxies log addresses.
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	// Neither fails when writing to memory.
	_ = form.WriteField("query", sql)
	for name, value := range params {
		_ = form.WriteField(name, value)
	}
	_ = form.Close()

	address := url.URL{Scheme: "https", Host: net.JoinHostPort(cfg.Host, strconv.Itoa(int(cfg.Port))), Path: "/", RawQuery: query.Encode()}
	if cfg.SSLMode == withoutSSL {
		address.Scheme = "http"
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, address.String(), &body)
	if err != nil {
		// The error quotes the address.
		return nil, errors.New("these connection details don't make an address")
	}
	req.SetBasicAuth(cfg.Username, cfg.Password)
	req.Header.Set("Content-Type", form.FormDataContentType())
	req.Header.Set("User-Agent", "glint")
	res, err := newClient().Do(req)
	if err != nil {
		// Without the address, which has the settings.
		var failed *url.Error
		if errors.As(err, &failed) {
			err = failed.Err
		}
		return nil, err
	}
	fromClickHouse := false
	for name := range res.Header {
		fromClickHouse = fromClickHouse || strings.HasPrefix(name, "X-Clickhouse-")
	}
	code, _ := strconv.Atoi(res.Header.Get("X-ClickHouse-Exception-Code"))
	if fromClickHouse && res.StatusCode == http.StatusOK && code == 0 {
		return res, nil
	}
	defer res.Body.Close()
	switch {
	case fromClickHouse:
		message, _ := io.ReadAll(io.LimitReader(res.Body, maxRefusal))
		return nil, &refusal{code: code, message: tidy(string(message))}
	case res.StatusCode >= http.StatusBadGateway && res.StatusCode <= http.StatusGatewayTimeout:
		return nil, errNotReady
	}
	return nil, errNotClickHouse
}

var (
	before = regexp.MustCompile(`^Code: \d+\. DB::Exception: `)
	after  = regexp.MustCompile(`(?s)\s*\([A-Z][A-Z0-9_]*\)(\s*\(version .*\))?\s*$`)
)

// tidy leaves out what surrounds ClickHouse's message: its code, which comes
// twice, and its version.
func tidy(message string) string {
	// Older versions put it inside an empty result.
	var result struct{ Exception string }
	if strings.HasPrefix(message, "{") && json.Unmarshal([]byte(message), &result) == nil && result.Exception != "" {
		message = result.Exception
	}
	return after.ReplaceAllString(before.ReplaceAllString(strings.ToValidUTF8(message, "�"), ""), "")
}

// ask runs one of Glint's own statements, and returns its rows as text.
func (cfg Config) ask(ctx context.Context, sql string) ([][]string, error) {
	settings := url.Values{}
	if deadline, ok := ctx.Deadline(); ok {
		// So that it also ends if hanging up goes unnoticed.
		settings.Set("max_execution_time", strconv.Itoa(max(1, int(time.Until(deadline).Seconds()))))
	}
	res, err := cfg.send(ctx, sql, nil, settings)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	var answer struct {
		Data [][]any `json:"data"`
	}
	in := json.NewDecoder(io.LimitReader(res.Body, maxMetadata))
	in.UseNumber()
	if err := in.Decode(&answer); err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, fmt.Errorf("read an answer: %w", err)
	}
	rows := make([][]string, len(answer.Data))
	for i, values := range answer.Data {
		rows[i] = make([]string, len(values))
		for j, v := range values {
			if v != nil {
				rows[i][j] = fmt.Sprint(v)
			}
		}
	}
	return rows, nil
}

// explain turns a failure to use the server into words for the user.
func (cfg Config) explain(ctx context.Context, err error) error {
	say := func(format string, args ...any) error {
		return source.NewConnectError(fmt.Sprintf(format, args...), err)
	}
	if errors.Is(ctx.Err(), context.Canceled) {
		return ctx.Err()
	}
	var refused *refusal
	if errors.As(err, &refused) {
		switch refused.code {
		case codeSignIn:
			return say("The username or password is wrong.")
		case codeUnknownDatabase:
			return say("There is no database named %q on this server.", cfg.Database)
		case codeReadonly:
			return say("This user can't be given a time limit, because its profile has readonly = 1. Set it to 2, or remove it. Glint only reads either way.")
		case codeTooManyQueries:
			return source.NewConnectError("This server has too many queries running. Try again in a moment.", fmt.Errorf("%w: %w", source.ErrFull, err))
		}
		return say("The server refused the connection: %s", refused.message)
	}
	var (
		unknownAuthority x509.UnknownAuthorityError
		wrongHost        x509.HostnameError
		invalidCert      x509.CertificateInvalidError
		verification     *tls.CertificateVerificationError
		dns              *net.DNSError
		op               *net.OpError
	)
	switch text := err.Error(); {
	case errors.As(err, &unknownAuthority), errors.As(err, &wrongHost), errors.As(err, &invalidCert), errors.As(err, &verification):
		return say("SSL failed: the server's certificate couldn't be verified.")
	case strings.Contains(text, "server gave HTTP response to HTTPS client"):
		return say("SSL failed: the server doesn't use SSL on port %d. ClickHouse's port for SSL is usually 8443.", cfg.Port)
	case errors.As(err, &dns):
		return say("Can't find the host %q. Check the spelling.", cfg.Host)
	case errors.As(err, &op) && op.Op == "dial":
		return say("Can't reach %s on port %d. Check the host and port, and that the server accepts connections from Glint.", cfg.Host, cfg.Port)
	case errors.Is(err, errNotReady), errors.Is(err, context.DeadlineExceeded):
		return say("The server didn't answer. If it's a ClickHouse Cloud service that was asleep, it's waking up: try again in a minute.")
	case strings.Contains(text, "tls: "), strings.Contains(text, "TLS handshake"):
		return say("SSL failed: Glint and the server couldn't agree on a secure connection.")
	// A port with SSL hangs up on a request without it, or answers in bytes.
	// Go says a server closed an idle connection when it hung up on a new one
	// before the request was sent: it tries a reused one again by itself.
	case errors.Is(err, errNotClickHouse), errors.Is(err, io.EOF), errors.Is(err, io.ErrUnexpectedEOF), errors.As(err, &op), strings.Contains(text, "malformed HTTP"),
		strings.Contains(text, "server closed idle connection"):
		return say("This isn't ClickHouse's HTTP port. It's usually 8443, or 8123 without SSL.")
	}
	return err
}
