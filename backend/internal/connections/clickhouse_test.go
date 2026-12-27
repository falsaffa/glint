package connections_test

import (
	"log/slog"
	"strings"
	"testing"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/filters"
	"github.com/falsaffa/glint/backend/internal/source/clickhouse/clickhousetest"
)

// newClickHouse is newFixture with an input for a reader of a new database.
func newClickHouse(t *testing.T) (*fixture, *clickhousetest.Database) {
	t.Helper()
	f, db := newFixture(t), clickhousetest.Newest(t)
	db.Exec(t, "CREATE TABLE orders (id UInt64 COMMENT 'From the shop', at DateTime) ENGINE = ReplacingMergeTree ORDER BY at")
	f.input = &glintv1.ConnectionInput{
		Name: "Events", Kind: glintv1.ConnectionKind_CONNECTION_KIND_CLICKHOUSE,
		Host: db.Host, Port: uint32(db.Port), Database: db.Name, Username: db.User(t, "", "SELECT ON "+db.Name+".*"),
		Password: clickhousetest.Password, SslMode: glintv1.SslMode_SSL_MODE_DISABLE,
	}
	return f, db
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

// Until its SQL is supported, ClickHouse's must fail with words, and never be
// read as another database's.
func TestClickHouseSaysWhatItCantDoYet(t *testing.T) {
	f, db := newClickHouse(t)
	id := f.create(t)
	f.settle(t, id)
	if _, queryErr := f.query(t, id, "SELECT 1"); queryErr == nil || queryErr.Message != "Glint can't run SQL on ClickHouse yet." {
		t.Errorf("got %v", queryErr)
	}
	found, err := f.FindTargets(admin(t), id, "SELECT * FROM orders WHERE at > '2026-01-01'")
	if err != nil || len(found.Targets) != 0 || found.Unreadable != "Glint can't find filters in ClickHouse's SQL yet." {
		t.Errorf("got %v, %v", found, err)
	}
	err = f.CheckCondition(admin(t), id, filters.Table{Schema: db.Name, Name: "orders"}, "id > 1")
	if err == nil || !strings.Contains(err.Error(), "ClickHouse's SQL isn't supported yet.") {
		t.Errorf("got %v", err)
	}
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
