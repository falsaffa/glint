package connections_test

import (
	"bytes"
	"context"
	"fmt"
	"log/slog"
	"net"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"connectrpc.com/connect"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/audit"
	"github.com/falsaffa/glint/backend/internal/audit/audittest"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/connections"
	"github.com/falsaffa/glint/backend/internal/database"
	"github.com/falsaffa/glint/backend/internal/queue"
	"github.com/falsaffa/glint/backend/internal/secret"
	"github.com/falsaffa/glint/backend/internal/source"
	"github.com/falsaffa/glint/backend/internal/testdb"
	"github.com/falsaffa/glint/backend/migrations"
)

const key = "0123456789abcdef0123456789abcdef"

// admin is a context for requests by an Admin, who alone manages connections.
func admin(t *testing.T) context.Context {
	return auth.WithUser(t.Context(), auth.User{ID: "00000000-0000-0000-0000-000000000001", Role: auth.RoleAdmin})
}

func TestOnlyAdminsManageConnections(t *testing.T) {
	f := newFixture(t)
	id := f.create(t)
	for _, role := range []auth.Role{auth.RoleEditor, auth.RoleViewer} {
		ctx := auth.WithUser(t.Context(), auth.User{ID: "00000000-0000-0000-0000-000000000002", Role: role})
		calls := map[string]func() error{
			"test": func() error {
				_, err := f.TestConnection(ctx, connect.NewRequest(&glintv1.TestConnectionRequest{Input: f.input}))
				return err
			},
			"create": func() error {
				_, err := f.CreateConnection(ctx, connect.NewRequest(&glintv1.CreateConnectionRequest{Input: f.input}))
				return err
			},
			"get": func() error {
				_, err := f.GetConnection(ctx, connect.NewRequest(&glintv1.GetConnectionRequest{Id: id}))
				return err
			},
			"update": func() error {
				_, err := f.UpdateConnection(ctx, connect.NewRequest(&glintv1.UpdateConnectionRequest{Id: id, Input: f.input}))
				return err
			},
			"delete": func() error {
				_, err := f.DeleteConnection(ctx, connect.NewRequest(&glintv1.DeleteConnectionRequest{Id: id}))
				return err
			},
			"sync": func() error {
				_, err := f.SyncSchema(ctx, connect.NewRequest(&glintv1.SyncSchemaRequest{ConnectionId: id}))
				return err
			},
		}
		for name, call := range calls {
			if err := call(); connect.CodeOf(err) != connect.CodePermissionDenied {
				t.Errorf("%s as %s: %v", name, role, err)
			}
		}
		// Anyone can still list them, for now.
		if _, err := f.ListConnections(ctx, connect.NewRequest(&glintv1.ListConnectionsRequest{})); err != nil {
			t.Errorf("list as %s: %v", role, err)
		}
	}
}

type fixture struct {
	*connections.Service
	glint *pgxpool.Pool
	// log saves the queries that are run.
	log *audit.Writer
	// source is a direct line to the customer's database, for setting it up.
	source *pgx.Conn
	input  *glintv1.ConnectionInput
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	return newFixtureOn(t, testdb.NewSource(t))
}

// newFixtureOn is like newFixture, with a source database of its own.
func newFixtureOn(t *testing.T, sourceURL string) *fixture {
	t.Helper()
	ctx := t.Context()
	pool, err := database.Open(ctx, testdb.New(t), "")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if _, err := database.Migrate(ctx, pool, migrations.FS); err != nil {
		t.Fatal(err)
	}
	q, err := queue.Start()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(q.Close)
	box, err := secret.NewBox(key)
	if err != nil {
		t.Fatal(err)
	}
	log := audittest.Writer(t, pool)
	store := connections.NewStore(pool, box, log)
	syncer, err := connections.NewSyncer(ctx, store, q.JetStream)
	if err != nil {
		t.Fatal(err)
	}
	syncCtx, stop := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { syncer.Run(syncCtx); close(done) }()
	t.Cleanup(func() { stop(); <-done })

	conn, err := pgx.Connect(ctx, sourceURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close(context.Background()) })

	return &fixture{
		Service: &connections.Service{
			Store: store, Syncer: syncer,
			Limits: source.Limits{Duration: 2 * time.Second, Rows: 100, Bytes: 100_000},
		},
		glint: pool, log: log, source: conn, input: inputFor(t, sourceURL),
	}
}

func inputFor(t *testing.T, address string) *glintv1.ConnectionInput {
	t.Helper()
	u, err := url.Parse(address)
	if err != nil {
		t.Fatal(err)
	}
	port, _ := strconv.Atoi(u.Port())
	password, _ := u.User.Password()
	return &glintv1.ConnectionInput{
		Name: "Shop", Host: u.Hostname(), Port: uint32(port), Database: strings.TrimPrefix(u.Path, "/"),
		Username: u.User.Username(), Password: password, SslMode: glintv1.SslMode_SSL_MODE_DISABLE,
	}
}

func (f *fixture) exec(t *testing.T, sql string) {
	t.Helper()
	if _, err := f.source.Exec(t.Context(), sql); err != nil {
		t.Fatal(err)
	}
}

func (f *fixture) create(t *testing.T) string {
	t.Helper()
	res, err := f.CreateConnection(admin(t), connect.NewRequest(&glintv1.CreateConnectionRequest{Input: f.input}))
	if err != nil {
		t.Fatal(err)
	}
	return res.Msg.Connection.Id
}

// settle waits for the sync to finish and returns the connection.
func (f *fixture) settle(t *testing.T, id string) *glintv1.Connection {
	t.Helper()
	for range 200 {
		res, err := f.GetConnection(admin(t), connect.NewRequest(&glintv1.GetConnectionRequest{Id: id}))
		if err != nil {
			t.Fatal(err)
		}
		switch res.Msg.Connection.SyncState {
		case glintv1.SyncState_SYNC_STATE_SUCCEEDED, glintv1.SyncState_SYNC_STATE_FAILED:
			return res.Msg.Connection
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatal("the sync didn't finish")
	return nil
}

// update saves the connection again as f.input has it.
func (f *fixture) update(t *testing.T, id string) {
	t.Helper()
	if _, err := f.UpdateConnection(admin(t), connect.NewRequest(&glintv1.UpdateConnectionRequest{Id: id, Input: f.input})); err != nil {
		t.Fatal(err)
	}
	f.settle(t, id)
}

func (f *fixture) sync(t *testing.T, id string) *glintv1.Connection {
	t.Helper()
	if _, err := f.SyncSchema(admin(t), connect.NewRequest(&glintv1.SyncSchemaRequest{ConnectionId: id})); err != nil {
		t.Fatal(err)
	}
	return f.settle(t, id)
}

// schema lists the synced tables as "schema.table(column type, ...)".
func (f *fixture) schema(t *testing.T, id string) (string, []*glintv1.Table) {
	t.Helper()
	res, err := f.GetSchema(admin(t), connect.NewRequest(&glintv1.GetSchemaRequest{ConnectionId: id}))
	if err != nil {
		t.Fatal(err)
	}
	var tables []string
	for _, table := range res.Msg.Tables {
		var columns []string
		for _, c := range table.Columns {
			columns = append(columns, c.Name+" "+c.Type)
		}
		tables = append(tables, fmt.Sprintf("%s.%s(%s)", table.Schema, table.Name, strings.Join(columns, ", ")))
	}
	return strings.Join(tables, "\n"), res.Msg.Tables
}

func (f *fixture) query(t *testing.T, id, sql string) (*glintv1.QueryResult, *glintv1.QueryError) {
	t.Helper()
	res, err := f.RunQuery(admin(t), connect.NewRequest(&glintv1.RunQueryRequest{ConnectionId: id, Query: sql}))
	if err != nil {
		t.Fatal(err)
	}
	return res.Msg.GetResult(), res.Msg.GetError()
}

func TestSyncFollowsTheSource(t *testing.T) {
	f := newFixture(t)
	f.exec(t, `
		CREATE SCHEMA sales;
		CREATE TABLE customers (region text, id int, name varchar(20) NOT NULL, PRIMARY KEY (region, id));
		COMMENT ON TABLE customers IS 'People who buy';
		COMMENT ON COLUMN customers.name IS 'Full name';
		CREATE TABLE sales.orders (id bigint PRIMARY KEY, customer_id int, customer_region text, total numeric(10,2),
			CONSTRAINT buyer FOREIGN KEY (customer_region, customer_id) REFERENCES customers (region, id));
		CREATE VIEW big_orders AS SELECT id FROM sales.orders;
		CREATE TABLE events (at date) PARTITION BY RANGE (at);
		CREATE TABLE events_2026 PARTITION OF events FOR VALUES FROM ('2026-01-01') TO ('2027-01-01');`)
	id := f.create(t)
	if conn := f.settle(t, id); conn.SyncState != glintv1.SyncState_SYNC_STATE_SUCCEEDED || conn.SyncedAt == nil || conn.QueryFormat != "" {
		t.Fatalf("got %v", conn)
	}
	got, tables := f.schema(t, id)
	want := `public.big_orders(id bigint)
public.customers(region text, id integer, name character varying(20))
public.events(at date)
sales.orders(id bigint, customer_id integer, customer_region text, total numeric(10,2))`
	if got != want {
		t.Fatalf("got:\n%s\nwant:\n%s", got, want)
	}
	customers, orders := tables[1], tables[3]
	if tables[0].Kind != glintv1.TableKind_TABLE_KIND_VIEW || customers.Comment != "People who buy" ||
		customers.Columns[2].Comment != "Full name" || customers.Columns[2].Nullable ||
		!customers.Columns[0].PrimaryKey || customers.Columns[2].PrimaryKey {
		t.Errorf("wrong details: %v", customers)
	}
	if len(orders.ForeignKeys) != 1 || strings.Join(orders.ForeignKeys[0].Columns, ",") != "customer_region,customer_id" ||
		strings.Join(orders.ForeignKeys[0].TargetColumns, ",") != "region,id" || orders.ForeignKeys[0].TargetTable != "customers" {
		t.Errorf("wrong foreign key: %v", orders.ForeignKeys)
	}

	// Change the source, then refresh.
	f.exec(t, `DROP VIEW big_orders; ALTER TABLE events ADD kind text; ALTER TABLE customers DROP name`)
	f.sync(t, id)
	got, changed := f.schema(t, id)
	want = `public.customers(region text, id integer)
public.events(at date, kind text)
sales.orders(id bigint, customer_id integer, customer_region text, total numeric(10,2))`
	if got != want {
		t.Fatalf("after changes, got:\n%s\nwant:\n%s", got, want)
	}
	if changed[0].Id != customers.Id {
		t.Error("a table's ID changed between syncs")
	}
	var removed int
	f.glint.QueryRow(t.Context(), `SELECT (SELECT count(*) FROM source_tables WHERE removed_at IS NOT NULL)
		+ (SELECT count(*) FROM source_columns c JOIN source_tables t ON t.id = c.table_id
			WHERE c.removed_at IS NOT NULL AND t.removed_at IS NULL)`).Scan(&removed)
	if removed != 2 {
		t.Errorf("expected the dropped view and column to be kept as removed, got %d", removed)
	}

	// Something that comes back is the same table as before.
	f.exec(t, `CREATE VIEW big_orders AS SELECT id FROM sales.orders`)
	f.sync(t, id)
	if _, again := f.schema(t, id); again[0].Id != tables[0].Id {
		t.Error("a table that came back got a new ID")
	}
}

func TestFailedSyncKeepsTheOldSchema(t *testing.T) {
	f := newFixture(t)
	f.exec(t, `CREATE TABLE things (id int)`)
	id := f.create(t)
	f.settle(t, id)
	before, _ := f.schema(t, id)

	// Break the connection behind Glint's back.
	if _, err := f.glint.Exec(t.Context(), `UPDATE connections SET database_name = 'gone'`); err != nil {
		t.Fatal(err)
	}
	conn := f.sync(t, id)
	if conn.SyncState != glintv1.SyncState_SYNC_STATE_FAILED || !strings.Contains(conn.SyncError, `"gone"`) || conn.SyncedAt == nil {
		t.Fatalf("got %v", conn)
	}
	if after, _ := f.schema(t, id); after != before || after == "" {
		t.Fatalf("schema changed from %q to %q", before, after)
	}
}

func TestInterruptedSyncsResume(t *testing.T) {
	f := newFixture(t)
	id := f.create(t)
	f.settle(t, id)
	if _, err := f.glint.Exec(t.Context(), `UPDATE connections SET sync_state = 'running'`); err != nil {
		t.Fatal(err)
	}
	ids, err := f.Store.UnfinishedSyncs(t.Context())
	if err != nil || len(ids) != 1 || ids[0] != id {
		t.Fatalf("got %v, %v", ids, err)
	}
	if err := f.Syncer.Enqueue(t.Context(), id); err != nil {
		t.Fatal(err)
	}
	if conn := f.settle(t, id); conn.SyncState != glintv1.SyncState_SYNC_STATE_SUCCEEDED {
		t.Fatalf("got %v", conn)
	}
}

func TestConnectionFailuresAreExplained(t *testing.T) {
	f := newFixture(t)
	closed, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	closedPort := closed.Addr().(*net.TCPAddr).Port
	closed.Close()

	tests := map[string]struct {
		change func(*glintv1.ConnectionInput)
		want   string
	}{
		"unreachable":      {func(in *glintv1.ConnectionInput) { in.Port = uint32(closedPort) }, "Can't reach"},
		"unknown host":     {func(in *glintv1.ConnectionInput) { in.Host = "nowhere.invalid" }, "Can't find the host"},
		"wrong password":   {func(in *glintv1.ConnectionInput) { in.Password = "wrong" }, "username or password"},
		"missing database": {func(in *glintv1.ConnectionInput) { in.Database = "missing" }, `no database named "missing"`},
		"no SSL":           {func(in *glintv1.ConnectionInput) { in.SslMode = glintv1.SslMode_SSL_MODE_REQUIRE }, "doesn't support SSL"},
		"several hosts":    {func(in *glintv1.ConnectionInput) { in.Host = "localhost,other" }, "only the host name"},
		"no name":          {func(in *glintv1.ConnectionInput) { in.Name = " " }, "Enter a name"},
	}
	for name, tt := range tests {
		t.Run(name, func(t *testing.T) {
			in := proto.CloneOf(f.input)
			tt.change(in)
			_, err := f.CreateConnection(admin(t), connect.NewRequest(&glintv1.CreateConnectionRequest{Input: in}))
			if err == nil || !strings.Contains(err.Error(), tt.want) {
				t.Errorf("got %v, want %q", err, tt.want)
			}
		})
	}
	var saved int
	f.glint.QueryRow(t.Context(), `SELECT count(*) FROM connections`).Scan(&saved)
	if saved != 0 {
		t.Errorf("%d failed connections were saved", saved)
	}
}

// lockedBuffer collects logs from the background sync while the test reads them.
type lockedBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *lockedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *lockedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func TestPasswordStaysSecret(t *testing.T) {
	var logs lockedBuffer
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelDebug})))
	defer slog.SetDefault(previous)

	f := newFixture(t)
	const password = "correct-horse-battery"
	role := fmt.Sprintf("secretive_%d", time.Now().UnixNano())
	f.exec(t, fmt.Sprintf(`CREATE ROLE %s LOGIN PASSWORD '%s'`, role, password))
	t.Cleanup(func() { f.source.Exec(context.Background(), `DROP ROLE `+role) })
	f.input.Username, f.input.Password = role, password
	id := f.create(t)
	conn := f.settle(t, id)
	f.query(t, id, "SELECT broken")

	var stored string
	if err := f.glint.QueryRow(t.Context(), `SELECT c::text || encode(secret_encrypted, 'escape') FROM connections c`).Scan(&stored); err != nil {
		t.Fatal(err)
	}
	response, _ := protojson.Marshal(conn)
	for where, text := range map[string]string{"database": stored, "response": string(response), "logs": logs.String()} {
		if strings.Contains(text, password) {
			t.Errorf("the password appears in the %s", where)
		}
	}

	// Editing without a password keeps it, unless the target changes.
	update := func(change func(*glintv1.ConnectionInput)) error {
		in := &glintv1.ConnectionInput{Name: "Renamed", Host: f.input.Host, Port: f.input.Port, Database: f.input.Database, Username: role, SslMode: f.input.SslMode}
		change(in)
		_, err := f.UpdateConnection(admin(t), connect.NewRequest(&glintv1.UpdateConnectionRequest{Id: id, Input: in}))
		if err == nil {
			return nil
		}
		_, testErr := f.TestConnection(admin(t), connect.NewRequest(&glintv1.TestConnectionRequest{Id: id, Input: in}))
		if testErr == nil {
			t.Error("testing allowed what saving refused")
		}
		return err
	}
	if err := update(func(*glintv1.ConnectionInput) {}); err != nil {
		t.Errorf("keeping the password: %v", err)
	}
	if err := update(func(in *glintv1.ConnectionInput) { in.Host = "127.0.0.1" }); err == nil || !strings.Contains(err.Error(), "password again") {
		t.Errorf("changing the host without the password: got %v", err)
	}
}

func TestWriteAccessIsReported(t *testing.T) {
	f := newFixture(t)
	role := fmt.Sprintf("reader_%d", time.Now().UnixNano())
	f.exec(t, fmt.Sprintf(`CREATE TABLE things (id int); CREATE ROLE %s LOGIN PASSWORD 'p'; GRANT SELECT ON things TO %[1]s`, role))
	t.Cleanup(func() { f.source.Exec(context.Background(), `DROP OWNED BY `+role+`; DROP ROLE `+role) })
	canWrite := func() bool {
		res, err := f.TestConnection(admin(t), connect.NewRequest(&glintv1.TestConnectionRequest{Input: f.input}))
		if err != nil {
			t.Fatal(err)
		}
		return res.Msg.CanWrite
	}
	if !canWrite() {
		t.Error("a superuser should be reported as able to write")
	}
	f.input.Username, f.input.Password = role, "p"
	if canWrite() {
		t.Error("a user with only SELECT was reported as able to write")
	}
}

func TestQueryResults(t *testing.T) {
	f := newFixture(t)
	id := f.create(t)
	result, queryErr := f.query(t, id, `SELECT 9007199254740993::bigint AS big, 0.10::numeric AS num, NULL::text AS nothing, '' AS empty, true AS yes -- done`)
	if queryErr != nil {
		t.Fatal(queryErr)
	}
	var got []string
	for i, v := range result.Rows[0].Values {
		text := "NULL"
		if v.Text != nil {
			text = strconv.Quote(*v.Text)
		}
		got = append(got, result.Columns[i].Name+" "+result.Columns[i].Type+" "+text)
	}
	want := `big int8 "9007199254740993", num numeric "0.10", nothing text NULL, empty text "", yes bool "true"`
	if strings.Join(got, ", ") != want {
		t.Fatalf("got  %s\nwant %s", strings.Join(got, ", "), want)
	}

	if result, _ := f.query(t, id, `SELECT 1 AS n WHERE false`); len(result.Columns) != 1 || len(result.Rows) != 0 {
		t.Errorf("empty result: %v", result)
	}
	_, queryErr = f.query(t, id, "SELECT *\nFROM missing")
	if queryErr == nil || queryErr.Message != `relation "missing" does not exist` || queryErr.Position != 15 {
		t.Errorf("got %v", queryErr)
	}
}

// On the oldest Postgres that Glint supports, and on the newest, since newer
// versions add ways of writing, such as procedures that commit.
func TestQueriesCannotWrite(t *testing.T) {
	for _, on := range []struct {
		name   string
		source func(*testing.T) string
	}{{"oldest", testdb.NewSource}, {"newest", testdb.NewNewestSource}} {
		t.Run(on.name, func(t *testing.T) { queriesCannotWrite(t, newFixtureOn(t, on.source(t)), on.name == "newest") })
	}
}

func queriesCannotWrite(t *testing.T, f *fixture, newest bool) {
	// Postgres 11 added procedures. The newest must have them, so that they're always tried.
	major, _, _ := strings.Cut(f.source.PgConn().ParameterStatus("server_version"), ".")
	version, _ := strconv.Atoi(major)
	procedures := version >= 11
	if newest && !procedures {
		t.Fatalf("the newest Postgres is version %d, which has no procedures to try", version)
	}
	f.exec(t, `CREATE TABLE things (id int); INSERT INTO things VALUES (1);
		CREATE FUNCTION sneaky() RETURNS void LANGUAGE sql AS 'DELETE FROM things'`)
	if procedures {
		f.exec(t, `CREATE PROCEDURE sneakier() LANGUAGE plpgsql AS 'BEGIN COMMIT; DELETE FROM things; END'`)
	}
	id := f.create(t) // The user is a superuser, so only Glint stands in the way.
	writes := []string{
		`INSERT INTO things VALUES (2)`,
		`UPDATE things SET id = 2`,
		`DELETE FROM things`,
		`DROP TABLE things`,
		`CREATE TABLE more (id int)`,
		`TRUNCATE things`,
		`WITH gone AS (DELETE FROM things RETURNING id) SELECT * FROM gone`,
		`EXPLAIN ANALYZE DELETE FROM things`,
		`SELECT sneaky()`,
		`DO $$ BEGIN COMMIT; DELETE FROM things; END $$`,
		`SELECT set_config('transaction_read_only', 'off', true), sneaky()`,
		`SELECT 1; DELETE FROM things`,
		`COMMIT; DELETE FROM things`,
		`ROLLBACK; BEGIN READ WRITE; DELETE FROM things; COMMIT`,
	}
	if procedures {
		writes = append(writes, `CALL sneakier()`)
	}
	for _, sql := range writes {
		if _, queryErr := f.query(t, id, sql); queryErr == nil {
			t.Errorf("%s: expected an error", sql)
		}
	}
	// These succeed on their own, but must not affect the next query.
	for _, sql := range []string{`COMMIT`, `SET SESSION CHARACTERISTICS AS TRANSACTION READ WRITE`, `SET TRANSACTION READ WRITE`} {
		f.query(t, id, sql)
		if _, queryErr := f.query(t, id, `DELETE FROM things`); queryErr == nil {
			t.Errorf("a write succeeded after %s", sql)
		}
	}
	var rows, sum int
	if err := f.source.QueryRow(t.Context(), `SELECT count(*), sum(id) FROM things`).Scan(&rows, &sum); err != nil || rows != 1 || sum != 1 {
		t.Fatalf("the data changed: rows=%d sum=%d err=%v", rows, sum, err)
	}
}

func TestQueryLimits(t *testing.T) {
	f := newFixture(t)
	id := f.create(t)

	result, queryErr := f.query(t, id, `SELECT generate_series(1, 100)`)
	if queryErr != nil || len(result.Rows) != 100 || result.Truncated {
		t.Errorf("exactly at the limit: rows=%d truncated=%v err=%v", len(result.GetRows()), result.GetTruncated(), queryErr)
	}
	start := time.Now()
	result, queryErr = f.query(t, id, `SELECT generate_series(1, 1000000000)`)
	if queryErr != nil || len(result.Rows) != 100 || !result.Truncated || time.Since(start) > 2*time.Second {
		t.Errorf("too many rows: rows=%d truncated=%v err=%v after %s", len(result.GetRows()), result.GetTruncated(), queryErr, time.Since(start))
	}
	result, queryErr = f.query(t, id, `SELECT repeat('x', 40000) FROM generate_series(1, 50)`)
	if queryErr != nil || len(result.Rows) != 2 || !result.Truncated {
		t.Errorf("too many bytes: rows=%d truncated=%v err=%v", len(result.GetRows()), result.GetTruncated(), queryErr)
	}
	if _, queryErr = f.query(t, id, `SELECT repeat('x', 5000000)`); queryErr == nil || !strings.Contains(queryErr.Message, "single row") {
		t.Errorf("huge row: got %v", queryErr)
	}
	if _, queryErr = f.query(t, id, `SELECT pg_sleep(60)`); queryErr == nil || !strings.Contains(queryErr.Message, "longer than 2s") {
		t.Errorf("slow query: got %v", queryErr)
	}
	f.expectIdle(t)
}

func TestCancellingStopsTheQueryOnTheServer(t *testing.T) {
	f := newFixture(t)
	f.Limits.Duration = time.Minute
	id := f.create(t)
	f.settle(t, id)
	ctx, cancel := context.WithCancel(admin(t))
	failed := make(chan error)
	go func() {
		_, err := f.RunQuery(ctx, connect.NewRequest(&glintv1.RunQueryRequest{ConnectionId: id, Query: `SELECT pg_sleep(60)`}))
		failed <- err
	}()
	for f.running(t) == 0 {
		time.Sleep(20 * time.Millisecond)
	}
	cancel()
	if err := <-failed; connect.CodeOf(err) != connect.CodeCanceled {
		t.Errorf("got %v", err)
	}
	f.expectIdle(t)
}

// A query that someone cancels, such as by closing the page, is still in the
// audit log, with its SQL and how long it ran.
func TestCancelledQueriesAreRecorded(t *testing.T) {
	f := newFixture(t)
	id := f.create(t)
	f.settle(t, id)
	if _, err := f.glint.Exec(t.Context(), `UPDATE settings SET audit_queries = true`); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(admin(t))
	done := make(chan struct{})
	go func() {
		defer close(done)
		_, _ = f.RunQuery(ctx, connect.NewRequest(&glintv1.RunQueryRequest{ConnectionId: id, Query: `SELECT pg_sleep(60)`}))
	}()
	for f.running(t) == 0 {
		time.Sleep(20 * time.Millisecond)
	}
	read := func() (outcome, sql string, took *int64) {
		t.Helper()
		audittest.Flush(t, f.log)
		if err := f.glint.QueryRow(t.Context(), `SELECT outcome, sql, duration_ms
			FROM audit_queries JOIN audit_sql ON hash = sql_hash`).Scan(&outcome, &sql, &took); err != nil {
			t.Fatal(err)
		}
		return outcome, sql, took
	}
	if outcome, sql, took := read(); outcome != "started" || sql != "SELECT pg_sleep(60)" || took != nil {
		t.Errorf("while it runs, it's %s, %s, %v", outcome, sql, took)
	}
	time.Sleep(20 * time.Millisecond)
	cancel()
	<-done
	if outcome, _, took := read(); outcome != "cancelled" || took == nil || *took < 20 {
		t.Errorf("once it's cancelled, it's %s, after %v", outcome, took)
	}
}

// running counts queries that Glint has in progress on the source.
func (f *fixture) running(t *testing.T) int {
	t.Helper()
	var n int
	err := f.source.QueryRow(t.Context(), `SELECT count(*) FROM pg_stat_activity
		WHERE datname = current_database() AND application_name = 'glint' AND state = 'active'`).Scan(&n)
	if err != nil {
		t.Fatal(err)
	}
	return n
}

func (f *fixture) expectIdle(t *testing.T) {
	t.Helper()
	for range 40 {
		if f.running(t) == 0 {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Error("a query is still running on the source")
}

func TestDeletingRemovesTheSchema(t *testing.T) {
	f := newFixture(t)
	f.exec(t, `CREATE TABLE things (id int)`)
	id := f.create(t)
	f.settle(t, id)
	if _, err := f.DeleteConnection(admin(t), connect.NewRequest(&glintv1.DeleteConnectionRequest{Id: id})); err != nil {
		t.Fatal(err)
	}
	var left int
	f.glint.QueryRow(t.Context(), `SELECT count(*) FROM source_tables`).Scan(&left)
	if left != 0 {
		t.Errorf("%d tables left", left)
	}
	_, err := f.GetConnection(admin(t), connect.NewRequest(&glintv1.GetConnectionRequest{Id: id}))
	if connect.CodeOf(err) != connect.CodeNotFound {
		t.Errorf("got %v", err)
	}
	f.exec(t, `SELECT id FROM things`)
}

func TestFindingFiltersUsesTheSyncedSchema(t *testing.T) {
	f := newFixture(t)
	f.exec(t, `CREATE TABLE orders (id int, created timestamptz, note text)`)
	id := f.create(t)
	if conn := f.settle(t, id); conn.SyncState != glintv1.SyncState_SYNC_STATE_SUCCEEDED {
		t.Fatalf("sync: %s", conn.SyncError)
	}

	// Only the schema says that created holds times and note doesn't.
	sql := `SELECT 'café' AS x FROM orders WHERE created > 'yesterday' AND note >= '2026-01-01'`
	find := func(connectionID string) *glintv1.FindFiltersResponse {
		t.Helper()
		res, err := f.FindFilters(admin(t), connect.NewRequest(&glintv1.FindFiltersRequest{ConnectionId: connectionID, Query: sql}))
		if err != nil {
			t.Fatal(err)
		}
		return res.Msg
	}

	found := find(id)
	if len(found.Targets) != 1 || found.Targets[0].Column != "created" || found.Targets[0].Written != nil {
		t.Fatalf("got %v", found.Targets)
	}
	// Ranges count characters, so the é before the condition counts once.
	r := found.Targets[0].Ranges[0]
	if got := string([]rune(sql)[r.Start:r.End]); got != "created > 'yesterday'" {
		t.Errorf("the range covers %q", got)
	}

	// Without it, Glint goes by the values: 'yesterday' isn't a time, and
	// '2026-01-01' is.
	if without := find(""); len(without.Targets) != 1 || without.Targets[0].Column != "note" {
		t.Errorf("without a schema, got %v", without.Targets)
	}

	_, err := f.FindFilters(admin(t), connect.NewRequest(&glintv1.FindFiltersRequest{ConnectionId: "00000000-0000-0000-0000-000000000000", Query: sql}))
	if connect.CodeOf(err) != connect.CodeNotFound {
		t.Errorf("an unknown connection gave %v", err)
	}
}

func TestFiltersChangeWhichRowsComeBack(t *testing.T) {
	f := newFixture(t)
	// Clocks in New York went forward on 2026-03-08, so that day was 23 hours
	// long. Rows 2 and 3 are on it, there, and rows 1 and 4 are just outside.
	f.exec(t, `
		CREATE TABLE events (id int, on_day date, at_local timestamp, at timestamptz);
		INSERT INTO events VALUES
			(1, '2026-03-07', '2026-03-07 23:59', '2026-03-08 04:59+00'),
			(2, '2026-03-08', '2026-03-08 00:00', '2026-03-08 05:00+00'),
			(3, '2026-03-08', '2026-03-08 23:59', '2026-03-09 03:59+00'),
			(4, '2026-03-09', '2026-03-09 00:00', '2026-03-09 04:00+00')`)
	f.input.TimeZone = "America/New_York"
	id := f.create(t)
	if conn := f.settle(t, id); conn.SyncState != glintv1.SyncState_SYNC_STATE_SUCCEEDED || conn.TimeZone != "America/New_York" {
		t.Fatalf("connection: %v", conn)
	}
	f.Now = func() time.Time { return time.Date(2026, 3, 9, 12, 0, 0, 0, time.UTC) }

	// run returns the ids of the rows that come back, or the error.
	run := func(sql string, value *glintv1.TimeRange) string {
		t.Helper()
		found, err := f.FindFilters(admin(t), connect.NewRequest(&glintv1.FindFiltersRequest{ConnectionId: id, Query: sql}))
		if err != nil || len(found.Msg.Targets) != 1 {
			t.Fatalf("finding filters: %v %v", found, err)
		}
		res, err := f.RunQuery(admin(t), connect.NewRequest(&glintv1.RunQueryRequest{
			ConnectionId: id, Query: sql,
			Filters: []*glintv1.FilterValue{{
				Targets: []string{found.Msg.Targets[0].Target},
				Value:   &glintv1.FilterValue_Time{Time: value},
			}},
		}))
		if err != nil {
			t.Fatal(err)
		}
		if e := res.Msg.GetError(); e != nil {
			return e.Message
		}
		var ids []string
		for _, row := range res.Msg.GetResult().Rows {
			ids = append(ids, *row.Values[0].Text)
		}
		return strings.Join(ids, ",")
	}

	theDay := &glintv1.TimeRange{Range: &glintv1.TimeRange_Absolute{Absolute: &glintv1.AbsoluteRange{
		From: &glintv1.TimeBound{Value: "2026-03-08", Inclusive: true},
		To:   &glintv1.TimeBound{Value: "2026-03-09"},
	}}}
	yesterday := &glintv1.TimeRange{Range: &glintv1.TimeRange_Relative{Relative: &glintv1.RelativeRange{
		Kind: glintv1.RelativeKind_RELATIVE_KIND_PREVIOUS, Unit: glintv1.TimeUnit_TIME_UNIT_DAY,
	}}}
	for _, column := range []string{"on_day", "at_local", "at"} {
		sql := fmt.Sprintf(`SELECT id FROM events WHERE %s >= '2026-01-01' ORDER BY id`, column)
		if got := run(sql, theDay); got != "2,3" {
			t.Errorf("%s on the day: got %s", column, got)
		}
		if got := run(sql, yesterday); got != "2,3" {
			t.Errorf("%s yesterday: got %s", column, got)
		}
		if got := run(sql, &glintv1.TimeRange{Range: &glintv1.TimeRange_AllTime{AllTime: &glintv1.AllTime{}}}); got != "1,2,3,4" {
			t.Errorf("%s for all time: got %s", column, got)
		}
	}

	sql := `SELECT id FROM events WHERE at >= '2026-01-01' ORDER BY id`
	sneaky := &glintv1.TimeRange{Range: &glintv1.TimeRange_Absolute{Absolute: &glintv1.AbsoluteRange{
		From: &glintv1.TimeBound{Value: "2026-03-08'; DROP TABLE events; --", Inclusive: true},
	}}}
	if got := run(sql, sneaky); !strings.Contains(got, "isn't a date or time Glint can read") {
		t.Errorf("a value with SQL in it gave %s", got)
	}
	if got := run(sql, nil); got != "A filter value needs a period." {
		t.Errorf("a value without a period gave %s", got)
	}

	res, err := f.RunQuery(admin(t), connect.NewRequest(&glintv1.RunQueryRequest{
		ConnectionId: id, Query: sql,
		Filters: []*glintv1.FilterValue{{Targets: []string{"main/where/gone"}, Value: &glintv1.FilterValue_Time{Time: theDay}}},
	}))
	if err != nil || !strings.HasPrefix(res.Msg.GetError().GetMessage(), "A filter's conditions aren't in the SQL any more.") {
		t.Errorf("a missing target gave %v, %v", res.Msg, err)
	}
	if got, _ := f.query(t, id, `SELECT count(*) FROM events`); *got.Rows[0].Values[0].Text != "4" {
		t.Error("the events table changed")
	}
}

func TestFiltersOfOtherKinds(t *testing.T) {
	f := newFixture(t)
	f.exec(t, `
		CREATE TYPE channel AS ENUM ('web', 'store', 'phone');
		CREATE TABLE sales (
			id int, status text, region varchar(20), ref uuid, via channel,
			qty integer, total numeric(10,2), paid boolean
		);
		INSERT INTO sales VALUES
			(1, 'paid', 'north', '6f1c1e2a-8a51-4bfa-9d0e-1f6a3b9c2d41', 'web', 1, 9.99, true),
			(2, 'sent', 'south', '6f1c1e2a-8a51-4bfa-9d0e-1f6a3b9c2d42', 'store', 5, 50.00, false),
			(3, 'it''s, {odd}', 'north', '6f1c1e2a-8a51-4bfa-9d0e-1f6a3b9c2d43', 'phone', 10, 100.00, NULL),
			(4, 'paid', NULL, NULL, 'web', 20, 250.50, true)`)
	id := f.create(t)
	if conn := f.settle(t, id); conn.SyncState != glintv1.SyncState_SYNC_STATE_SUCCEEDED {
		t.Fatalf("connection: %v", conn)
	}

	// run finds sql's one target, gives it value, and returns the ids of the
	// rows that come back, or the error.
	run := func(sql string, value *glintv1.FilterValue) string {
		t.Helper()
		found, err := f.FindFilters(admin(t), connect.NewRequest(&glintv1.FindFiltersRequest{ConnectionId: id, Query: sql}))
		if err != nil || len(found.Msg.Targets) != 1 {
			t.Fatalf("finding filters in %s: %v %v", sql, found, err)
		}
		value.Targets = []string{found.Msg.Targets[0].Target}
		value.Name = "Pick"
		res, err := f.RunQuery(admin(t), connect.NewRequest(&glintv1.RunQueryRequest{
			ConnectionId: id, Query: sql, Filters: []*glintv1.FilterValue{value},
		}))
		if err != nil {
			t.Fatal(err)
		}
		if e := res.Msg.GetError(); e != nil {
			return e.Message
		}
		var ids []string
		for _, row := range res.Msg.GetResult().Rows {
			ids = append(ids, *row.Values[0].Text)
		}
		return strings.Join(ids, ",")
	}
	text := func(negated bool, values ...string) *glintv1.FilterValue {
		return &glintv1.FilterValue{Value: &glintv1.FilterValue_Text{Text: &glintv1.TextValues{Values: values, Negated: negated}}}
	}
	number := func(from, to *glintv1.NumberBound) *glintv1.FilterValue {
		return &glintv1.FilterValue{Value: &glintv1.FilterValue_Number{Number: &glintv1.NumberRange{From: from, To: to}}}
	}
	boolean := func(v bool) *glintv1.FilterValue {
		return &glintv1.FilterValue{Value: &glintv1.FilterValue_Boolean{Boolean: &glintv1.BoolValue{Value: v}}}
	}
	anyValue := func() *glintv1.FilterValue {
		return &glintv1.FilterValue{Value: &glintv1.FilterValue_Any{Any: &glintv1.AnyValue{}}}
	}
	at := func(v string, inclusive bool) *glintv1.NumberBound {
		return &glintv1.NumberBound{Value: v, Inclusive: inclusive}
	}

	tests := []struct {
		name  string
		sql   string
		value *glintv1.FilterValue
		want  string
	}{
		{"text is one of", `SELECT id FROM sales WHERE status = 'sent' ORDER BY id`, text(false, "paid", "it's, {odd}"), "1,3,4"},
		{"text is not one of", `SELECT id FROM sales WHERE status = 'sent' ORDER BY id`, text(true, "paid"), "2,3"},
		{"varchar", `SELECT id FROM sales WHERE region IN ('east') ORDER BY id`, text(false, "north"), "1,3"},
		{"uuid", `SELECT id FROM sales WHERE ref = '6f1c1e2a-8a51-4bfa-9d0e-1f6a3b9c2d41' ORDER BY id`, text(false, "6f1c1e2a-8a51-4bfa-9d0e-1f6a3b9c2d42"), "2"},
		{"enum", `SELECT id FROM sales WHERE via = 'web' ORDER BY id`, text(false, "store", "phone"), "2,3"},
		{"enum, not one of", `SELECT id FROM sales WHERE via <> 'web' ORDER BY id`, text(true, "web"), "2,3"},
		{"integer between", `SELECT id FROM sales WHERE qty > 0 ORDER BY id`, number(at("5", true), at("10", true)), "2,3"},
		{"integer equals", `SELECT id FROM sales WHERE qty > 0 ORDER BY id`, number(at("20", true), at("20", true)), "4"},
		{"numeric over", `SELECT id FROM sales WHERE total < 1000 ORDER BY id`, number(at("50", false), nil), "3,4"},
		{"numeric at most", `SELECT id FROM sales WHERE total < 1000 ORDER BY id`, number(nil, at("50.00", true)), "1,2"},
		{"true", `SELECT id FROM sales WHERE paid = false ORDER BY id`, boolean(true), "1,4"},
		{"false, from a bare column", `SELECT id FROM sales WHERE paid ORDER BY id`, boolean(false), "2"},
		{"any", `SELECT id FROM sales WHERE via = 'web' ORDER BY id`, anyValue(), "1,2,3,4"},

		// Values are only ever values.
		{"a value with SQL in it", `SELECT id FROM sales WHERE status = 'sent' ORDER BY id`, text(false, "paid'); DROP TABLE sales; --"), ""},
		{"a number with SQL in it", `SELECT id FROM sales WHERE qty > 0 ORDER BY id`, number(at("1; DROP TABLE sales", true), nil), "The filter “Pick” needs a number, and “1; DROP TABLE sales” isn't one."},

		// Values the column can't hold fail, naming the filter.
		{"a word for a number", `SELECT id FROM sales WHERE qty > 0 ORDER BY id`, number(at("abc", true), nil), "The filter “Pick” needs a number, and “abc” isn't one."},
		{"a fraction for a whole number", `SELECT id FROM sales WHERE qty > 0 ORDER BY id`, number(at("1.5", true), nil), "The filter “Pick” needs a whole number"},
		{"not an ID", `SELECT id FROM sales WHERE ref = '6f1c1e2a-8a51-4bfa-9d0e-1f6a3b9c2d41' ORDER BY id`, text(false, "nope"), "The filter “Pick” is for IDs, and “nope” isn't one."},
		{"not one of the enum's", `SELECT id FROM sales WHERE via = 'web' ORDER BY id`, text(false, "fax"), "The filter “Pick” has a value its column can't hold: invalid input value for enum channel: \"fax\""},
		{"the wrong kind", `SELECT id FROM sales WHERE qty > 0 ORDER BY id`, text(false, "5"), "The filter “Pick” holds text, and the conditions on qty in the main query hold numbers."},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := run(tt.sql, tt.value); !(got == tt.want || (len(tt.want) > 20 && strings.HasPrefix(got, tt.want))) {
				t.Errorf("got %q, want %q", got, tt.want)
			}
		})
	}
	if got, _ := f.query(t, id, `SELECT count(*) FROM sales`); *got.Rows[0].Values[0].Text != "4" {
		t.Error("the sales table changed")
	}
}

func TestListingATextFiltersValues(t *testing.T) {
	f := newFixture(t)
	f.exec(t, `
		CREATE TYPE channel AS ENUM ('web', 'store');
		CREATE SCHEMA "Odd ""Schema""";
		CREATE TABLE "Odd ""Schema"""."My Table" ("Region; DROP" varchar(20), via channel, n int);
		INSERT INTO "Odd ""Schema"""."My Table" VALUES ('south', 'web', 1), ('north', 'store', 2), (NULL, 'web', 3), ('north', NULL, 4);
		CREATE TABLE many (code text);
		INSERT INTO many SELECT 'c' || lpad(i::text, 4, '0') FROM generate_series(1, 600) i`)
	id := f.create(t)
	if conn := f.settle(t, id); conn.SyncState != glintv1.SyncState_SYNC_STATE_SUCCEEDED {
		t.Fatalf("connection: %v", conn)
	}
	list := func(sql string) (*glintv1.ListFilterValuesResponse, error) {
		t.Helper()
		found, err := f.FindFilters(admin(t), connect.NewRequest(&glintv1.FindFiltersRequest{ConnectionId: id, Query: sql}))
		if err != nil || len(found.Msg.Targets) != 1 {
			t.Fatalf("finding filters in %s: %v %v", sql, found, err)
		}
		res, err := f.ListFilterValues(admin(t), connect.NewRequest(&glintv1.ListFilterValuesRequest{
			ConnectionId: id, Query: sql, Target: found.Msg.Targets[0].Target,
		}))
		if err != nil {
			return nil, err
		}
		return res.Msg, nil
	}

	res, err := list(`SELECT * FROM "Odd ""Schema"""."My Table" t WHERE t."Region; DROP" = 'x'`)
	if err != nil || !res.FromColumn || res.More || strings.Join(res.Values, ",") != "north,south" {
		t.Errorf("a varchar column gave %v, %v", res, err)
	}
	res, err = list(`SELECT * FROM "Odd ""Schema"""."My Table" WHERE via IN ('web')`)
	if err != nil || strings.Join(res.Values, ",") != "store,web" {
		t.Errorf("an enum column gave %v, %v", res, err)
	}
	res, err = list(`SELECT * FROM many WHERE code = 'x'`)
	if err != nil || !res.More || len(res.Values) != 500 || res.Values[0] != "c0001" || res.Values[499] != "c0500" {
		t.Errorf("600 values gave %d, more %v, %v", len(res.Values), res.GetMore(), err)
	}
	// An expression isn't a column, so its values can't be read.
	res, err = list(`SELECT * FROM many WHERE lower(code) = 'x'`)
	if err != nil || res.FromColumn || len(res.Values) != 0 {
		t.Errorf("an expression gave %v, %v", res, err)
	}
	if _, err := list(`SELECT * FROM many WHERE length(code) > 3`); connect.CodeOf(err) != connect.CodeInvalidArgument {
		t.Errorf("a number target gave %v", err)
	}
}

func TestLocalNowIsInTheConnectionsTimeZone(t *testing.T) {
	f := newFixture(t)
	f.input.TimeZone = "Asia/Kuwait"
	id := f.create(t)
	// Late in the evening in UTC, it's already tomorrow there.
	f.Now = func() time.Time { return time.Date(2026, 12, 23, 22, 30, 0, 0, time.UTC) }
	now, err := f.LocalNow(t.Context(), id)
	if err != nil || now.Format("2006-01-02T15:04") != "2026-12-24T01:30" {
		t.Errorf("got %v, %v", now, err)
	}
	if _, err := f.LocalNow(t.Context(), "nope"); connect.CodeOf(err) != connect.CodeNotFound {
		t.Errorf("an unknown connection gave %v", err)
	}
}

func TestTimeZonesAreChecked(t *testing.T) {
	f := newFixture(t)
	f.input.TimeZone = "Mars/Olympus_Mons"
	_, err := f.CreateConnection(admin(t), connect.NewRequest(&glintv1.CreateConnectionRequest{Input: f.input}))
	if connect.CodeOf(err) != connect.CodeInvalidArgument {
		t.Errorf("an unknown time zone gave %v", err)
	}
	f.input.TimeZone = ""
	id := f.create(t)
	if conn := f.settle(t, id); conn.TimeZone != "UTC" {
		t.Errorf("no time zone gave %q", conn.TimeZone)
	}
}

func TestViewersCantWriteQueries(t *testing.T) {
	f := newFixture(t)
	id := f.create(t)
	ctx := auth.WithUser(t.Context(), auth.User{ID: "00000000-0000-0000-0000-000000000002", Role: auth.RoleViewer})
	calls := map[string]func() error{
		"run": func() error {
			_, err := f.RunQuery(ctx, connect.NewRequest(&glintv1.RunQueryRequest{ConnectionId: id, Query: "SELECT 1"}))
			return err
		},
		"schema": func() error {
			_, err := f.GetSchema(ctx, connect.NewRequest(&glintv1.GetSchemaRequest{ConnectionId: id}))
			return err
		},
		"find filters": func() error {
			_, err := f.FindFilters(ctx, connect.NewRequest(&glintv1.FindFiltersRequest{ConnectionId: id, Query: "SELECT 1"}))
			return err
		},
		"filter values": func() error {
			_, err := f.ListFilterValues(ctx, connect.NewRequest(&glintv1.ListFilterValuesRequest{ConnectionId: id, Query: "SELECT 1", Target: "main/where/x"}))
			return err
		},
	}
	for name, call := range calls {
		if err := call(); connect.CodeOf(err) != connect.CodePermissionDenied {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestCanQueryIsGranted(t *testing.T) {
	f := newFixture(t)
	id := f.create(t)
	f.settle(t, id)
	var benID, analysts string
	if err := f.glint.QueryRow(t.Context(), `
		INSERT INTO users (email, name, role) VALUES ('ben@example.com', 'Ben', 'editor')
		RETURNING id`).Scan(&benID); err != nil {
		t.Fatal(err)
	}
	if err := f.glint.QueryRow(t.Context(), `INSERT INTO groups (name) VALUES ('Analysts') RETURNING id`).Scan(&analysts); err != nil {
		t.Fatal(err)
	}
	ben := auth.WithUser(t.Context(), auth.User{ID: benID, Role: auth.RoleEditor})
	calls := map[string]func() error{
		"run": func() error {
			_, err := f.RunQuery(ben, connect.NewRequest(&glintv1.RunQueryRequest{ConnectionId: id, Query: "SELECT 1"}))
			return err
		},
		"schema": func() error {
			_, err := f.GetSchema(ben, connect.NewRequest(&glintv1.GetSchemaRequest{ConnectionId: id}))
			return err
		},
		"find filters": func() error {
			_, err := f.FindFilters(ben, connect.NewRequest(&glintv1.FindFiltersRequest{ConnectionId: id, Query: "SELECT 1"}))
			return err
		},
	}
	listed := func() int {
		res, err := f.ListConnections(ben, connect.NewRequest(&glintv1.ListConnectionsRequest{}))
		if err != nil {
			t.Fatal(err)
		}
		return len(res.Msg.Connections)
	}
	// A new connection is for admins until they grant it.
	for name, call := range calls {
		if err := call(); connect.CodeOf(err) != connect.CodePermissionDenied {
			t.Errorf("%s without Can query: %v", name, err)
		}
	}
	if n := listed(); n != 0 {
		t.Errorf("Ben sees %d connections", n)
	}

	// Through a group Ben is in.
	if _, err := f.glint.Exec(t.Context(), `INSERT INTO group_members (group_id, user_id) VALUES ($1, $2)`, analysts, benID); err != nil {
		t.Fatal(err)
	}
	group := &glintv1.Principal{Who: &glintv1.Principal_GroupId{GroupId: analysts}}
	if _, err := f.SetConnectionGrants(admin(t), connect.NewRequest(&glintv1.SetConnectionGrantsRequest{ConnectionId: id, Principals: []*glintv1.Principal{group}})); err != nil {
		t.Fatal(err)
	}
	for name, call := range calls {
		if err := call(); err != nil {
			t.Errorf("%s with Can query: %v", name, err)
		}
	}
	if n := listed(); n != 1 {
		t.Errorf("Ben sees %d connections", n)
	}
	got, err := f.GetConnectionGrants(admin(t), connect.NewRequest(&glintv1.GetConnectionGrantsRequest{ConnectionId: id}))
	if err != nil || len(got.Msg.Principals) != 1 || got.Msg.Principals[0].Name != "Analysts" {
		t.Fatalf("got %v, %v", got, err)
	}

	// Only admins see or change who can query.
	if _, err := f.GetConnectionGrants(ben, connect.NewRequest(&glintv1.GetConnectionGrantsRequest{ConnectionId: id})); connect.CodeOf(err) != connect.CodePermissionDenied {
		t.Errorf("Ben reading grants: %v", err)
	}
	if _, err := f.SetConnectionGrants(ben, connect.NewRequest(&glintv1.SetConnectionGrantsRequest{ConnectionId: id})); connect.CodeOf(err) != connect.CodePermissionDenied {
		t.Errorf("Ben changing grants: %v", err)
	}
	// Someone who isn't in Glint can't be granted it.
	stranger := &glintv1.Principal{Who: &glintv1.Principal_UserId{UserId: "00000000-0000-0000-0000-0000000000ff"}}
	if _, err := f.SetConnectionGrants(admin(t), connect.NewRequest(&glintv1.SetConnectionGrantsRequest{ConnectionId: id, Principals: []*glintv1.Principal{stranger}})); connect.CodeOf(err) != connect.CodeInvalidArgument {
		t.Errorf("a stranger: %v", err)
	}
}
