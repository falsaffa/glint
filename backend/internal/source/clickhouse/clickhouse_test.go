package clickhouse

import (
	"context"
	"crypto/x509"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/falsaffa/glint/backend/internal/source"
	"github.com/falsaffa/glint/backend/internal/source/clickhouse/clickhousetest"
)

func configFor(db *clickhousetest.Database, user string) Config {
	return Config{Host: db.Host, Port: db.Port, Database: db.Name, Username: user, Password: clickhousetest.Password, SSLMode: withoutSSL, MaxQueries: 8}
}

// at points a config at a stand-in for a server.
func at(t *testing.T, address string) Config {
	t.Helper()
	u, err := url.Parse(address)
	if err != nil {
		t.Fatal(err)
	}
	port, _ := strconv.Atoi(u.Port())
	cfg := Config{Host: u.Hostname(), Port: uint16(port), Database: "default", Username: "glint", Password: "test", SSLMode: withoutSSL}
	if u.Scheme == "https" {
		cfg.SSLMode = "verify-full"
	}
	return cfg
}

func TestReadingTheSchema(t *testing.T) {
	clickhousetest.OnEach(t, func(t *testing.T, db *clickhousetest.Database) {
		db.Exec(t,
			`CREATE TABLE orders (id UInt64, region LowCardinality(Nullable(String)), note Nullable(String) COMMENT 'What the buyer''s note says',
				at DateTime64(3, 'Asia/Riyadh'), total Decimal(18, 2), day Date MATERIALIZED toDate(at), twice Decimal(18, 2) ALIAS total * 2, raw String EPHEMERAL)
				ENGINE = ReplacingMergeTree ORDER BY (at, id) COMMENT 'One row for each order'`,
			`CREATE VIEW recent AS SELECT id FROM orders`,
			`CREATE MATERIALIZED VIEW per_day ENGINE = SummingMergeTree ORDER BY day AS SELECT toDate(at) AS day, count() AS orders FROM orders GROUP BY day`,
			"CREATE TABLE `odd \"name\\`` (`a.b` UInt8, `c\\\\d` UInt8) ENGINE = MergeTree ORDER BY tuple()",
			`CREATE TABLE away (id UInt64) ENGINE = URL('http://127.0.0.1:1/', CSV)`,
			`CREATE TABLE hidden (id UInt64) ENGINE = Memory`,
		)
		user := db.User(t, "", "SELECT ON "+db.Name+".*")
		db.Exec(t, "REVOKE SELECT ON "+db.Name+".hidden FROM "+user)
		schema, err := configFor(db, user).ReadSchema(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		var got strings.Builder
		for _, table := range schema.Tables {
			if table.Schema != db.Name {
				t.Errorf("a table of another database is there: %s", table.TableName)
				continue
			}
			fmt.Fprintf(&got, "%s %s %s %q\n", table.Name, table.Kind, table.Engine, table.Comment)
			for _, c := range table.Columns {
				fmt.Fprintf(&got, "  %s %s", c.Name, c.Type)
				if c.Nullable {
					got.WriteString(" null")
				}
				if c.PrimaryKeyPosition != nil {
					fmt.Fprintf(&got, " key%d", *c.PrimaryKeyPosition)
				}
				if c.Comment != "" {
					fmt.Fprintf(&got, " %q", c.Comment)
				}
				got.WriteString("\n")
			}
		}
		want := `away foreign_table URL ""
  id UInt64
odd "name` + "`" + ` table MergeTree ""
  a.b UInt8
  c\d UInt8
orders table ReplacingMergeTree "One row for each order"
  id UInt64 key1
  region LowCardinality(Nullable(String)) null
  note Nullable(String) null "What the buyer's note says"
  at DateTime64(3, 'Asia/Riyadh') key2
  total Decimal(18, 2)
  day Date
  twice Decimal(18, 2)
per_day materialized_view MaterializedView ""
  day Date
  orders UInt64
recent view View ""
  id UInt64
`
		if got.String() != want {
			t.Errorf("got:\n%s\nwant:\n%s", got.String(), want)
		}
	})
}

func TestTheReportOnAUser(t *testing.T) {
	clickhousetest.OnEach(t, func(t *testing.T, db *clickhousetest.Database) {
		db.Exec(t, "CREATE TABLE t (a UInt8, b UInt8) ENGINE = Memory", "CREATE ROLE writer_"+db.Name, "GRANT INSERT ON "+db.Name+".t TO writer_"+db.Name)
		t.Cleanup(func() { db.Exec(t, "DROP ROLE writer_"+db.Name) })
		read := "SELECT ON " + db.Name + ".*"
		for name, test := range map[string]struct {
			settings string
			grants   []string
			want     source.Report
		}{
			"a reader":                     {"", []string{read}, source.Report{}},
			"a reader of one column":       {"", []string{"SELECT(a) ON " + db.Name + ".t"}, source.Report{}},
			"a reader with own tables":     {"", []string{read, "CREATE TEMPORARY TABLE ON *.*"}, source.Report{}},
			"nobody":                       {"", nil, source.Report{SeesNothing: true}},
			"a writer":                     {"", []string{read, "INSERT(a) ON " + db.Name + ".t"}, source.Report{CanWrite: true}},
			"someone who changes tables":   {"", []string{read, "ALTER ADD COLUMN ON " + db.Name + ".*"}, source.Report{CanWrite: true}},
			"a writer through a role":      {"", []string{read, "writer_" + db.Name}, source.Report{CanWrite: true}},
			"a writer with everything":     {"", []string{"ALL ON " + db.Name + ".*"}, source.Report{CanWrite: true}},
			"a writer whose profile reads": {"readonly = 2", []string{"ALL ON " + db.Name + ".*"}, source.Report{}},
		} {
			got, err := configFor(db, db.User(t, test.settings, test.grants...)).Test(t.Context())
			if err != nil || got != test.want {
				t.Errorf("%s: got %+v, %v, want %+v", name, got, err, test.want)
			}
		}
	})
}

func TestReadingOnly(t *testing.T) {
	clickhousetest.OnEach(t, func(t *testing.T, db *clickhousetest.Database) {
		db.Exec(t, "CREATE TABLE t (a UInt8) ENGINE = Memory")
		for _, settings := range []string{"", "readonly = 2"} {
			cfg := configFor(db, db.User(t, settings, "ALL ON "+db.Name+".*"))
			for _, sql := range []string{"INSERT INTO t VALUES (1)", "DROP TABLE t", "TRUNCATE TABLE t", "CREATE TABLE u (a UInt8) ENGINE = Memory", "ALTER TABLE t ADD COLUMN b UInt8"} {
				var refused *refusal
				if _, err := cfg.ask(t.Context(), sql); !errors.As(err, &refused) || refused.code != codeReadonly {
					t.Errorf("%q with profile %q: got %v", sql, settings, err)
				}
			}
			if rows, err := cfg.ask(t.Context(), "SELECT count() FROM t"); err != nil || rows[0][0] != "0" {
				t.Errorf("got %v, %v", rows, err)
			}
		}
	})
}

// said is the message for the user, or what else came back.
func said(err error) string {
	var failed *source.ConnectError
	if errors.As(err, &failed) {
		return failed.Error()
	}
	return fmt.Sprintf("not for the user: %v", err)
}

const wrongPort = "This isn't ClickHouse's HTTP port. It's usually 8443, or 8123 without SSL."

func TestServerFailuresAreExplained(t *testing.T) {
	clickhousetest.OnEach(t, func(t *testing.T, db *clickhousetest.Database) {
		reader := configFor(db, db.User(t, "", "SELECT ON "+db.Name+".*"))
		for name, test := range map[string]struct {
			change func(*Config)
			want   string
		}{
			"a wrong password":   {func(c *Config) { c.Password = "wrong" }, "The username or password is wrong."},
			"an unknown user":    {func(c *Config) { c.Username = "nobody" }, "The username or password is wrong."},
			"a missing database": {func(c *Config) { c.Database = "shop" }, `There is no database named "shop" on this server.`},
			"a read-only profile": {func(c *Config) { c.Username = db.User(t, "readonly = 1") },
				"This user can't be given a time limit, because its profile has readonly = 1. Set it to 2, or remove it. Glint only reads either way."},
			"SSL on the port without it": {func(c *Config) { c.SSLMode = "verify-full" },
				fmt.Sprintf("SSL failed: the server doesn't use SSL on port %d. ClickHouse's port for SSL is usually 8443.", db.Port)},
		} {
			cfg := reader
			test.change(&cfg)
			if _, err := cfg.Test(t.Context()); said(err) != test.want {
				t.Errorf("%s: got %s", name, said(err))
			}
			if _, err := cfg.ReadSchema(t.Context()); said(err) != test.want {
				t.Errorf("%s, reading the schema: got %s", name, said(err))
			}
		}
	})
}

func TestOtherServersAreExplained(t *testing.T) {
	answer := func(status int, header, body string) http.HandlerFunc {
		return func(w http.ResponseWriter, _ *http.Request) {
			if header != "" {
				w.Header().Set("X-ClickHouse-Query-Id", header)
			}
			w.WriteHeader(status)
			fmt.Fprint(w, body)
		}
	}
	var followed bool
	elsewhere := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { followed = true }))
	defer elsewhere.Close()
	plain := func(h http.HandlerFunc) Config {
		s := httptest.NewServer(h)
		t.Cleanup(s.Close)
		return at(t, s.URL)
	}
	secure := httptest.NewTLSServer(answer(200, "", ""))
	defer secure.Close()
	withoutIt := at(t, secure.URL)
	withoutIt.SSLMode = withoutSSL
	// Closed again, so nothing answers there.
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	nobody := at(t, "http://"+l.Addr().String())
	l.Close()
	hangsUp, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer hangsUp.Close()
	go func() {
		for {
			conn, err := hangsUp.Accept()
			if err != nil {
				return
			}
			conn.Close()
		}
	}()
	unknown := nobody
	unknown.Host = "db.invalid"

	for name, test := range map[string]struct {
		cfg  Config
		want string
	}{
		"another website": {plain(answer(200, "", "internal secret")), wrongPort},
		"another refusal": {plain(answer(400, "", "internal secret")), wrongPort},
		"a redirect": {plain(func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, elsewhere.URL, http.StatusTemporaryRedirect)
		}), wrongPort},
		"SSL without it":    {withoutIt, wrongPort},
		"one that hangs up": {at(t, "http://"+hangsUp.Addr().String()), wrongPort},
		"an unknown issuer": {at(t, secure.URL), "SSL failed: the server's certificate couldn't be verified."},
		"nothing":           {nobody, fmt.Sprintf("Can't reach 127.0.0.1 on port %d. Check the host and port, and that the server accepts connections from Glint.", nobody.Port)},
		"an unknown host":   {unknown, `Can't find the host "db.invalid". Check the spelling.`},
		"a sleeping one": {plain(answer(503, "", "internal secret")),
			"The server didn't answer. If it's a ClickHouse Cloud service that was asleep, it's waking up: try again in a minute."},
		"an old one": {plain(answer(200, "1", `{"data": [["24.3.18.7", 1]]}`)), "This server runs ClickHouse 24.3.18.7. Glint needs version 24.8 or newer."},
	} {
		_, err := test.cfg.Test(t.Context())
		if said(err) != test.want {
			t.Errorf("%s: got %s", name, said(err))
		}
		if strings.Contains(fmt.Sprint(err), "secret") {
			t.Errorf("%s: what it said is in the error: %v", name, err)
		}
	}
	if followed {
		t.Error("a redirect was followed")
	}
}

// A server that hangs up on a new connection is told apart by when it does: Go
// says EOF if the request was sent, and that the server closed an idle
// connection if it wasn't. "One that hangs up" above gets either, by chance.
func TestHangingUpBeforeTheRequestIsExplained(t *testing.T) {
	cfg := at(t, "http://127.0.0.1:1")
	err := &url.Error{Op: "Post", URL: "http://127.0.0.1:1/", Err: errors.New("http: server closed idle connection")}
	if got := said(cfg.explain(t.Context(), err)); got != wrongPort {
		t.Errorf("got %s", got)
	}
}

func TestAFullServerIsTriedAgain(t *testing.T) {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("X-ClickHouse-Exception-Code", "202")
		w.WriteHeader(http.StatusInternalServerError)
		fmt.Fprint(w, "Code: 202. DB::Exception: Too many simultaneous queries. Maximum: 100. (TOO_MANY_SIMULTANEOUS_QUERIES) (version 26.8.78.4 (official build))")
	}))
	defer s.Close()
	_, err := at(t, s.URL).ReadSchema(t.Context())
	if !errors.Is(err, source.ErrFull) || said(err) != "This server has too many queries running. Try again in a moment." {
		t.Errorf("got %v", err)
	}
}

func TestSlowAndCancelledRequests(t *testing.T) {
	left := make(chan struct{}, 2)
	s := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		_ = r.ParseMultipartForm(1 << 20)
		<-r.Context().Done()
		left <- struct{}{}
	}))
	defer s.Close()
	slow, stop := context.WithTimeout(t.Context(), 50*time.Millisecond)
	defer stop()
	if _, err := at(t, s.URL).Test(slow); !strings.HasPrefix(said(err), "The server didn't answer.") {
		t.Errorf("got %v", err)
	}
	<-left
	cancelled, cancel := context.WithCancel(t.Context())
	time.AfterFunc(50*time.Millisecond, cancel)
	if _, err := at(t, s.URL).Test(cancelled); !errors.Is(err, context.Canceled) || strings.HasPrefix(said(err), "The server") {
		t.Errorf("got %v", err)
	}
	<-left
}

func TestSSL(t *testing.T) {
	db := clickhousetest.Newest(t)
	db.Exec(t, "CREATE TABLE t (a UInt8) ENGINE = Memory")
	target, _ := url.Parse(fmt.Sprintf("http://%s:%d", db.Host, db.Port))
	front := httptest.NewTLSServer(httputil.NewSingleHostReverseProxy(target))
	defer front.Close()
	roots = x509.NewCertPool()
	roots.AddCert(front.Certificate())
	defer func() { roots = nil }()

	cfg := at(t, front.URL)
	cfg.Database, cfg.Username = db.Name, db.User(t, "", "SELECT ON "+db.Name+".*")
	if report, err := cfg.Test(t.Context()); err != nil || report != (source.Report{}) {
		t.Errorf("got %+v, %v", report, err)
	}
	// The certificate is for 127.0.0.1 and example.com.
	cfg.Host = "localhost"
	if _, err := cfg.Test(t.Context()); said(err) != "SSL failed: the server's certificate couldn't be verified." {
		t.Errorf("got %v", err)
	}
}

func TestWhatIsSent(t *testing.T) {
	var got *http.Request
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseMultipartForm(1 << 20)
		got = r
		w.Header().Set("X-ClickHouse-Query-Id", "1")
		fmt.Fprint(w, `{"data": []}`)
	}))
	defer s.Close()
	cfg := at(t, s.URL)
	cfg.Username, cfg.Password = "réader", "pass:wörd &?"
	if _, err := cfg.ask(t.Context(), "SELECT 'private'"); err != nil {
		t.Fatal(err)
	}
	user, password, _ := got.BasicAuth()
	if user != cfg.Username || password != cfg.Password {
		t.Errorf("signed in as %q, %q", user, password)
	}
	if got.MultipartForm.Value["query"][0] != "SELECT 'private'" || strings.Contains(got.URL.String(), "private") || strings.Contains(got.URL.String(), "pass") {
		t.Errorf("sent %s with %v", got.URL, got.MultipartForm.Value)
	}
	if q := got.URL.Query(); q.Get("readonly") != "1" || q.Get("database") != "default" || q.Get("log_comment") != "glint" {
		t.Errorf("sent %s", got.URL)
	}
}

func TestVersions(t *testing.T) {
	for version, want := range map[string]bool{
		"24.8.14.39": true, "24.10.1.1": true, "25.1.0": true, "26.8.78.4": true, "24.8.4.13-lts": true,
		"24.7.9.1": false, "23.12.1.1": false, "": false, "nonsense": false,
	} {
		if supported(version) != want {
			t.Errorf("%q: got %v", version, !want)
		}
	}
}

func TestTidyingMessages(t *testing.T) {
	for message, want := range map[string]string{
		"Code: 497. DB::Exception: rd: Not enough privileges. (ACCESS_DENIED) (version 24.8.14.39 (official build))\n": "rd: Not enough privileges.",
		"Code: 62. DB::Exception: Syntax error: failed at position 1 (SELEC). (SYNTAX_ERROR)":                          "Syntax error: failed at position 1 (SELEC).",
		"Something else": "Something else",
	} {
		if got := tidy(message); got != want {
			t.Errorf("got %q, want %q", got, want)
		}
	}
}
