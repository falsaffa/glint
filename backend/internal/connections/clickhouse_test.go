package connections_test

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/encoding/prototext"
	"google.golang.org/protobuf/proto"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/filters"
	"github.com/falsaffa/glint/backend/internal/source/clickhouse/clickhousetest"
)

// newClickHouse is newFixture with an input for a reader of a new database.
func newClickHouse(t *testing.T) (*fixture, *clickhousetest.Database) {
	t.Helper()
	f, db := newFixture(t), clickhousetest.Newest(t)
	db.Exec(t, "CREATE TABLE orders (id UInt64 COMMENT 'From the shop', at DateTime) ENGINE = ReplacingMergeTree ORDER BY at")
	f.input = clickHouseInput(t, db)
	return f, db
}

func clickHouseInput(t *testing.T, db *clickhousetest.Database) *glintv1.ConnectionInput {
	return &glintv1.ConnectionInput{
		Name: "Events", Kind: glintv1.ConnectionKind_CONNECTION_KIND_CLICKHOUSE,
		Host: db.Host, Port: uint32(db.Port), Database: db.Name, Username: db.User(t, "", "SELECT ON "+db.Name+".*"),
		Password: clickhousetest.Password, SslMode: glintv1.SslMode_SSL_MODE_DISABLE,
	}
}

func TestClickHouseConnection(t *testing.T) {
	f, db := newClickHouse(t)
	tested, err := f.TestConnection(admin(t), connect.NewRequest(&glintv1.TestConnectionRequest{Input: f.input}))
	if err != nil || tested.Msg.CanWrite || tested.Msg.SeesNothing || tested.Msg.MostConnections != 0 {
		t.Fatalf("test: %v, %v", tested, err)
	}
	id := f.create(t)
	conn := f.settle(t, id)
	want := &glintv1.Connection{
		Id: id, Name: "Events", Kind: glintv1.ConnectionKind_CONNECTION_KIND_CLICKHOUSE,
		Host: db.Host, Port: uint32(db.Port), Database: db.Name, Username: f.input.Username, SslMode: glintv1.SslMode_SSL_MODE_DISABLE,
		QueriesAtOnce: 8, TimeZone: "UTC", SyncState: glintv1.SyncState_SYNC_STATE_SUCCEEDED, SyncedAt: conn.SyncedAt,
	}
	if !proto.Equal(conn, want) {
		t.Errorf("got %v, want %v", conn, want)
	}
	text, tables := f.schema(t, id)
	if want := db.Name + ".orders(id UInt64, at DateTime)"; text != want {
		t.Errorf("got %s, want %s", text, want)
	}
	if orders := tables[0]; orders.Engine != "ReplacingMergeTree" || orders.Columns[0].PrimaryKey || !orders.Columns[1].PrimaryKey {
		t.Errorf("got %v", orders)
	}
	// A new engine is a change, though the table is the same one.
	db.Exec(t, "DROP TABLE orders", "CREATE TABLE orders (id UInt64, at DateTime) ENGINE = MergeTree ORDER BY at")
	f.sync(t, id)
	if _, again := f.schema(t, id); again[0].Engine != "MergeTree" || again[0].Id != tables[0].Id {
		t.Errorf("got %v", again)
	}
}

func TestQueryingClickHouse(t *testing.T) {
	f, db := newClickHouse(t)
	db.Exec(t, "INSERT INTO orders VALUES (18446744073709551615, '2026-01-01 09:00:00'), (2, '2026-01-02 09:00:00')")
	id := f.create(t)
	f.settle(t, id)
	result, queryErr := f.query(t, id, "SELECT toDate(at) AS day, max(id) AS top FROM orders GROUP BY day WITH TOTALS ORDER BY day SETTINGS max_threads = 1")
	if queryErr != nil {
		t.Fatal(queryErr)
	}
	want := `columns:{name:"day" type:"date"} columns:{name:"top" type:"uint64"} ` +
		`rows:{values:{text:"2026-01-01"} values:{text:"18446744073709551615"}} rows:{values:{text:"2026-01-02"} values:{text:"2"}} ` +
		`totals:{values:{text:"1970-01-01"} values:{text:"18446744073709551615"}}`
	result.DurationMs = 0
	if got := strings.Join(strings.Fields(prototext.MarshalOptions{}.Format(result)), " "); got != want {
		t.Errorf("got %s", got)
	}
	_, queryErr = f.query(t, id, "SELECT 'é' FROM")
	if queryErr == nil || queryErr.Message != "Syntax error at the end of the query." || queryErr.Position != 16 {
		t.Errorf("got %v", queryErr)
	}
	if _, queryErr = f.query(t, id, "KILL QUERY WHERE 1"); queryErr == nil || !strings.HasPrefix(queryErr.Message, "Glint only runs read-only queries") {
		t.Errorf("got %v", queryErr)
	}
}

// ClickHouse counts them, since only it knows how many it's running.
func TestOnlySoManyClickHouseQueriesRunAtOnce(t *testing.T) {
	f, db := newClickHouse(t)
	f.input.QueriesAtOnce = 3
	id := f.create(t)
	f.settle(t, id)
	var asking sync.WaitGroup
	for range 12 {
		asking.Go(func() {
			if _, queryErr := f.query(t, id, "SELECT sleep(0.3)"); queryErr != nil {
				t.Error(queryErr)
			}
		})
	}
	done := make(chan struct{})
	go func() { asking.Wait(); close(done) }()
	// ClickHouse still lists a query for a moment after answering it, when Glint
	// has rightly started the next. One that hasn't had time to sleep is running.
	running := "SELECT count() FROM system.processes WHERE user = '" + f.input.Username + "' AND query LIKE 'SELECT sleep%' AND elapsed < 0.3"
	most := 0
	for ended := false; !ended; {
		n, _ := strconv.Atoi(db.Ask(t, running))
		most = max(most, n)
		select {
		case <-done:
			ended = true
		case <-time.After(5 * time.Millisecond):
		}
	}
	if most != 3 {
		t.Errorf("%d ran at once, want 3", most)
	}
}

// A ClickHouse Cloud service that was asleep holds the request until it's awake,
// which takes longer than a query may.
func TestAClickHouseThatWasAsleep(t *testing.T) {
	f, db := newClickHouse(t)
	target, _ := url.Parse(fmt.Sprintf("http://%s:%d", db.Host, db.Port))
	proxy := httputil.NewSingleHostReverseProxy(target)
	var asleep atomic.Bool
	front := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if asleep.Load() {
			time.Sleep(2500 * time.Millisecond)
		}
		proxy.ServeHTTP(w, r)
	}))
	defer front.Close()
	address, _ := url.Parse(front.URL)
	port, _ := strconv.Atoi(address.Port())
	f.input.Host, f.input.Port = address.Hostname(), uint32(port)
	id := f.create(t)
	f.settle(t, id)
	asleep.Store(true)
	f.Limits.Duration = time.Second
	if result, queryErr := f.query(t, id, "SELECT 1"); queryErr != nil || len(result.Rows) != 1 {
		t.Errorf("got %v, %v", result, queryErr)
	}
}

// Until filters support its SQL, ClickHouse's must fail with words, and never be
// read as another database's.
func TestAnAIAppIsToldAboutClickHouse(t *testing.T) {
	f, _ := newClickHouse(t)
	app := auth.WithApp(admin(t), "Claude")
	res, err := f.CreateConnection(app, connect.NewRequest(&glintv1.CreateConnectionRequest{Input: f.input}))
	if err != nil {
		t.Fatal(err)
	}
	id := res.Msg.Connection.Id
	f.settle(t, id)
	notes := func(ctx context.Context, id string) string {
		t.Helper()
		res, err := f.GetSchema(ctx, connect.NewRequest(&glintv1.GetSchemaRequest{ConnectionId: id}))
		if err != nil {
			t.Fatal(err)
		}
		return res.Msg.SqlNotes
	}
	for _, says := range []string{"FROM orders AS o FINAL", "join_use_nulls", "group_by_use_nulls", "SETTINGS", "FORMAT"} {
		if got := notes(app, id); !strings.Contains(got, says) {
			t.Errorf("got %q without %s", got, says)
		}
	}
	// What it's told runs.
	for sql, missing := range map[string]bool{
		"SELECT max(e.number) FROM orders AS o FINAL RIGHT JOIN numbers(1) AS n ON n.number = o.id LEFT JOIN numbers(1, 1) AS e ON e.number = n.number":                             false,
		"SELECT max(e.number) FROM orders AS o FINAL RIGHT JOIN numbers(1) AS n ON n.number = o.id LEFT JOIN numbers(1, 1) AS e ON e.number = n.number SETTINGS join_use_nulls = 1": true,
	} {
		if result, queryErr := f.query(t, id, sql); queryErr != nil || len(result.Rows) != 1 || (result.Rows[0].Values[0].Text == nil) != missing {
			t.Errorf("%s: got %v, %v", sql, result, queryErr)
		}
	}
	if got := notes(admin(t), id); got != "" {
		t.Errorf("the website got %q", got)
	}
	postgres := newFixture(t)
	id = postgres.create(t)
	postgres.settle(t, id)
	f = postgres
	if got := notes(app, id); got != "" {
		t.Errorf("Postgres got %q", got)
	}
}

func TestClickHouseIsForThoseWhoCanQuery(t *testing.T) {
	f, _ := newClickHouse(t)
	id := f.create(t)
	f.settle(t, id)
	editor := auth.WithUser(t.Context(), auth.User{ID: "00000000-0000-0000-0000-000000000002", Role: auth.RoleEditor})
	if _, err := f.RunQuery(editor, connect.NewRequest(&glintv1.RunQueryRequest{ConnectionId: id, Query: "SELECT 1"})); connect.CodeOf(err) != connect.CodeNotFound && connect.CodeOf(err) != connect.CodePermissionDenied {
		t.Errorf("someone without Can query ran a query: %v", err)
	}
	if _, err := f.GetSchema(editor, connect.NewRequest(&glintv1.GetSchemaRequest{ConnectionId: id})); connect.CodeOf(err) != connect.CodeNotFound && connect.CodeOf(err) != connect.CodePermissionDenied {
		t.Errorf("someone without Can query read the schema: %v", err)
	}
}

func TestClickHouseFilters(t *testing.T) {
	f, db := newClickHouse(t)
	db.Exec(t, `CREATE TABLE sales (id UInt32, day Date, at DateTime('UTC'), status LowCardinality(Nullable(String)), state Enum8('open' = 1, 'closed' = 2),
		code FixedString(4), "odd `+"`"+`name" String, total Decimal(9, 2)) ENGINE = MergeTree ORDER BY id`,
		`INSERT INTO sales VALUES (1, '2026-12-01', '2026-12-01 00:30:00', 'paid', 'open', 'US', 'a', 5), (2, '2026-12-01', '2026-11-30 23:30:00', 'it''s', 'closed', 'KW', 'b', 7.25),
			(3, '2026-11-30', '2026-12-31 22:00:00', NULL, 'open', 'US', 'c', 9)`)
	f.input.TimeZone = "Asia/Kuwait"
	id := f.create(t)
	f.settle(t, id)
	number := func(from string) *glintv1.FilterValue {
		return &glintv1.FilterValue{Name: "Total", Value: &glintv1.FilterValue_Number{Number: &glintv1.NumberRange{From: &glintv1.NumberBound{Value: from, Inclusive: true}}}}
	}
	for _, tt := range []struct {
		where  string
		values []*glintv1.FilterValue
		want   string
	}{
		{"FROM sales WHERE status = 'x' AND day > '2020-01-01'", nil, ""},
		{"FROM sales WHERE status = 'x' AND day > '2020-01-01'", []*glintv1.FilterValue{text("paid", "it's"), since("2026-12-01")}, "1, 2"},
		{"FROM " + db.Name + ".sales s PREWHERE s.day > '2020-01-01' WHERE s.total > 100", []*glintv1.FilterValue{since("2026-12-01"), number("7.25")}, "2"},
		// The day starts in the connection's time zone, which is 3 hours ahead.
		{"FROM sales WHERE at > '2020-01-01'", []*glintv1.FilterValue{since("2026-12-01")}, "1, 2, 3"},
		{"FROM (SELECT id, at AS seen FROM sales) WHERE seen > '2020-01-01'", []*glintv1.FilterValue{since("2026-12-01T03:00:00")}, "1, 3"},
		// A whole day is a day in every time zone.
		{"FROM (SELECT id, day AS seen FROM sales) WHERE seen > '2020-01-01'", []*glintv1.FilterValue{since("2026-12-01")}, "1, 2"},
	} {
		if got, msg := f.filtered(t, id, "SELECT id "+tt.where+" ORDER BY id", tt.values...); got != tt.want || msg != "" {
			t.Errorf("%s: got %q %s, want %q", tt.where, got, msg, tt.want)
		}
	}

	list := func(column string) string {
		t.Helper()
		sql := "SELECT 1 FROM sales WHERE " + column + " = 'open'"
		found, err := f.FindTargets(admin(t), id, sql)
		if err != nil || len(found.Targets) != 1 {
			t.Fatalf("%s: got %v, %v", column, found, err)
		}
		res, err := f.ListFilterValues(admin(t), connect.NewRequest(&glintv1.ListFilterValuesRequest{ConnectionId: id, Query: sql, Target: found.Targets[0].Key}))
		if err != nil {
			t.Fatal(err)
		}
		return strings.Join(res.Msg.Values, "|")
	}
	for column, want := range map[string]string{"status": "it's|paid", "state": "closed|open", "code": "KW|US", "`odd ``name`": "a|b|c"} {
		if got := list(column); got != want {
			t.Errorf("%s: listed %q, want %q", column, got, want)
		}
	}

	reader, err := f.Reader(t.Context(), id)
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"sales", db.Name + ".sales"} {
		if table, err := reader.Table(name); err != nil || table != (filters.Table{Schema: db.Name, Name: "sales"}) {
			t.Errorf("%s is %v, %v", name, table, err)
		}
	}

	// It says why a filter can't work, and doesn't run the query without it.
	if _, msg := f.filtered(t, id, "SELECT 1 FROM (SELECT id AS seen FROM sales) WHERE seen > '2020-01-01'", since("2026-12-01")); !strings.Contains(msg, "The filter “Period” can't be used, because seen holds UInt32") {
		t.Errorf("not a time: %q", msg)
	}
}

// ClickHouse 24.8 refuses a value that isn't one of an enum's, and newer ones
// give no rows.
func TestClickHouseEnumWithoutTheValue(t *testing.T) {
	clickhousetest.OnEach(t, func(t *testing.T, db *clickhousetest.Database) {
		f := newFixture(t)
		db.Exec(t, "CREATE TABLE sales (id UInt32, state Enum8('open' = 1)) ENGINE = MergeTree ORDER BY id", "INSERT INTO sales VALUES (1, 'open')")
		f.input = clickHouseInput(t, db)
		id := f.create(t)
		f.settle(t, id)
		got, msg := f.filtered(t, id, "SELECT id FROM sales WHERE state = 'open'", text("it's"))
		if db.Port == 1244 && !strings.Contains(msg, "The filter “Status” has a value its column can't hold") || db.Port != 1244 && (got != "" || msg != "") {
			t.Errorf("got %q, %q", got, msg)
		}
	})
}

func TestEditingClickHouse(t *testing.T) {
	f, db := newClickHouse(t)
	id := f.create(t)
	f.settle(t, id)
	update := func(change func(*glintv1.ConnectionInput)) error {
		in := proto.Clone(f.input).(*glintv1.ConnectionInput)
		in.Password = ""
		change(in)
		_, err := f.UpdateConnection(admin(t), connect.NewRequest(&glintv1.UpdateConnectionRequest{Id: id, Input: in}))
		return err
	}
	// The stored password is kept, and an empty database is ClickHouse's own.
	if err := update(func(in *glintv1.ConnectionInput) { in.Name, in.Database, in.QueriesAtOnce = "Renamed", "", 3 }); err != nil {
		t.Fatal(err)
	}
	if conn := f.settle(t, id); conn.Name != "Renamed" || conn.Database != "default" || conn.QueriesAtOnce != 3 || conn.SyncError != "" {
		t.Errorf("got %v", conn)
	}
	for name, test := range map[string]struct {
		change func(*glintv1.ConnectionInput)
		want   string
	}{
		"another host":    {func(in *glintv1.ConnectionInput) { in.Host = "127.0.0.1" }, "Enter the password again"},
		"another port":    {func(in *glintv1.ConnectionInput) { in.Port = 1244 }, "Enter the password again"},
		"another SSL":     {func(in *glintv1.ConnectionInput) { in.SslMode = glintv1.SslMode_SSL_MODE_VERIFY_FULL }, "Enter the password again"},
		"no SSL mode":     {func(in *glintv1.ConnectionInput) { in.SslMode = 0 }, "Choose an SSL mode."},
		"SSL unchecked":   {func(in *glintv1.ConnectionInput) { in.SslMode = glintv1.SslMode_SSL_MODE_REQUIRE }, "Choose Verify or Disable"},
		"SSL if it can":   {func(in *glintv1.ConnectionInput) { in.SslMode = glintv1.SslMode_SSL_MODE_PREFER }, "Choose Verify or Disable"},
		"a colon":         {func(in *glintv1.ConnectionInput) { in.Username = "a:b" }, "a username that has a colon"},
		"no username":     {func(in *glintv1.ConnectionInput) { in.Username = "" }, "Enter a username."},
		"an address":      {func(in *glintv1.ConnectionInput) { in.Host = "https://" + db.Host }, "Enter only the host name"},
		"too many":        {func(in *glintv1.ConnectionInput) { in.QueriesAtOnce = 101 }, "between 1 and 100"},
		"another kind":    {func(in *glintv1.ConnectionInput) { in.Kind = glintv1.ConnectionKind_CONNECTION_KIND_POSTGRES }, "kind can't change"},
		"a wrong login":   {func(in *glintv1.ConnectionInput) { in.Password = "wrong" }, "The username or password is wrong."},
		"a gone database": {func(in *glintv1.ConnectionInput) { in.Database = "nowhere" }, `There is no database named "nowhere"`},
	} {
		if err := update(test.change); err == nil || !strings.Contains(err.Error(), test.want) {
			t.Errorf("%s: got %v", name, err)
		}
	}
	if conn := f.settle(t, id); conn.Name != "Renamed" || conn.QueriesAtOnce != 3 {
		t.Errorf("a refused change was saved: %v", conn)
	}
}

func TestClickHousePasswordStaysSecret(t *testing.T) {
	var logs lockedBuffer
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelDebug})))
	defer slog.SetDefault(previous)

	f, db := newClickHouse(t)
	const password = "Horse-battery-7"
	db.Exec(t, "ALTER USER "+f.input.Username+" IDENTIFIED BY '"+password+"'")
	f.input.Password = password
	id := f.create(t)
	conn := f.settle(t, id)
	// A sync that fails is logged.
	db.Exec(t, "ALTER USER "+f.input.Username+" IDENTIFIED BY 'changed'")
	failed := f.sync(t, id)
	if failed.SyncError != "The username or password is wrong." {
		t.Errorf("got %q", failed.SyncError)
	}
	var stored string
	if err := f.glint.QueryRow(t.Context(), `
		SELECT (SELECT c::text || encode(secret_encrypted, 'escape') FROM connections c) || (SELECT coalesce(string_agg(e::text, ''), '') FROM audit_events e)`).Scan(&stored); err != nil {
		t.Fatal(err)
	}
	response, _ := protojson.Marshal(conn)
	for where, text := range map[string]string{"database": stored, "response": string(response) + failed.String(), "logs": logs.String()} {
		if strings.Contains(text, password) {
			t.Errorf("the password is in the %s", where)
		}
	}
}
