package connections_test

import (
	"log/slog"
	"net/http/httptest"
	"strings"
	"testing"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/source/bigquery/bigquerytest"
)

// newBigQuery is newFixture with an input for a stand-in for BigQuery.
func newBigQuery(t *testing.T) (*fixture, *bigquerytest.Server) {
	t.Helper()
	f, shop := newFixture(t), bigquerytest.Shop()
	h := httptest.NewServer(shop)
	t.Cleanup(h.Close)
	f.Store.BigQueryTestURL = h.URL
	f.input = &glintv1.ConnectionInput{
		Name: "Warehouse", Kind: glintv1.ConnectionKind_CONNECTION_KIND_BIGQUERY,
		Bigquery: &glintv1.BigQueryInput{ServiceAccountKey: shop.Key()},
	}
	return f, shop
}

func TestBigQueryConnection(t *testing.T) {
	f, _ := newBigQuery(t)
	tested, err := f.TestConnection(admin(t), connect.NewRequest(&glintv1.TestConnectionRequest{Input: f.input}))
	if err != nil || tested.Msg.CanWrite || tested.Msg.SeesNothing {
		t.Fatalf("test: %v, %v", tested, err)
	}
	id := f.create(t)
	conn := f.settle(t, id)
	want := &glintv1.BigQueryDetails{Project: bigquerytest.Project, ServiceAccount: bigquerytest.Email, MaxQueryBytes: 100 << 30}
	if conn.Kind != glintv1.ConnectionKind_CONNECTION_KIND_BIGQUERY || !proto.Equal(conn.Bigquery, want) || conn.SyncError != "" {
		t.Errorf("got %v", conn)
	}
	schema, _ := f.schema(t, id)
	if want := "shop.events_*(event STRING, device STRUCT<category STRING>, device.category STRING)\n" +
		"shop.orders(id INT64, status STRING, country STRING, ordered_on DATE)"; schema != want {
		t.Errorf("got %s", schema)
	}
	result, queryErr := f.query(t, id, "SELECT status, COUNT(*) AS orders FROM shop.orders GROUP BY status")
	if queryErr != nil || len(result.Rows) != 3 {
		t.Errorf("got %v, %v", result, queryErr)
	}
	if _, queryErr = f.query(t, id, "SELECT nonsense"); queryErr == nil || queryErr.Position != 8 {
		t.Errorf("got %v", queryErr)
	}
}

func TestEditingBigQuery(t *testing.T) {
	f, shop := newBigQuery(t)
	id := f.create(t)
	f.settle(t, id)
	update := func(change func(*glintv1.ConnectionInput)) error {
		in := proto.Clone(f.input).(*glintv1.ConnectionInput)
		in.Bigquery.ServiceAccountKey = ""
		change(in)
		_, err := f.UpdateConnection(admin(t), connect.NewRequest(&glintv1.UpdateConnectionRequest{Id: id, Input: in}))
		return err
	}
	// The stored key is kept, and zero means no limit.
	if err := update(func(in *glintv1.ConnectionInput) { in.Name, in.Bigquery.MaxQueryBytes = "Renamed", new(int64(0)) }); err != nil {
		t.Fatal(err)
	}
	if conn := f.settle(t, id); conn.Name != "Renamed" || conn.Bigquery.MaxQueryBytes != 0 || conn.Bigquery.ServiceAccount != bigquerytest.Email {
		t.Errorf("got %v", conn)
	}
	for name, change := range map[string]func(*glintv1.ConnectionInput){
		"another kind": func(in *glintv1.ConnectionInput) {
			in.Kind, in.Host, in.Port = glintv1.ConnectionKind_CONNECTION_KIND_POSTGRES, "localhost", 1
		},
		"a tiny limit":         func(in *glintv1.ConnectionInput) { in.Bigquery.MaxQueryBytes = new(int64(1000)) },
		"a negative limit":     func(in *glintv1.ConnectionInput) { in.Bigquery.MaxQueryBytes = new(int64(-1)) },
		"a project's name":     func(in *glintv1.ConnectionInput) { in.Bigquery.Project = "My Shop" },
		"a path as project":    func(in *glintv1.ConnectionInput) { in.Bigquery.Project = "shop/../other" },
		"a project not theirs": func(in *glintv1.ConnectionInput) { in.Bigquery.Project = "someone-elses" },
		"a broken key":         func(in *glintv1.ConnectionInput) { in.Bigquery.ServiceAccountKey = "{}" },
	} {
		if err := update(change); err == nil {
			t.Errorf("%s was saved", name)
		}
	}
	shop.RefuseKey = true
	f.input.Bigquery.ServiceAccountKey = ""
	if _, err := f.CreateConnection(admin(t), connect.NewRequest(&glintv1.CreateConnectionRequest{Input: f.input})); err == nil {
		t.Error("a connection without a key was saved")
	}
}

func TestBigQueryKeyStaysSecret(t *testing.T) {
	var logs lockedBuffer
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelDebug})))
	defer slog.SetDefault(previous)

	f, shop := newBigQuery(t)
	id := f.create(t)
	conn := f.settle(t, id)
	f.query(t, id, "SELECT nonsense")
	var stored string
	if err := f.glint.QueryRow(t.Context(), `SELECT c::text || encode(secret_encrypted, 'escape') FROM connections c`).Scan(&stored); err != nil {
		t.Fatal(err)
	}
	response, _ := protojson.Marshal(conn)
	// A line from the middle of the private key, which is in the file as it is.
	secret := strings.Split(shop.Key(), `\n`)[3]
	for where, text := range map[string]string{"database": stored, "response": string(response), "logs": logs.String()} {
		if strings.Contains(text, secret) || strings.Contains(text, "PRIVATE KEY") || strings.Contains(text, "test-token") {
			t.Errorf("the key is in the %s", where)
		}
	}
}

// orders counts orders by status, for orders of a status and since a day.
const orders = "SELECT status, COUNT(*) AS orders FROM shop.orders WHERE status = 'paid' AND ordered_on >= '2026-01-01' GROUP BY status"

func (f *fixture) filtered(t *testing.T, id, sql string, values ...*glintv1.FilterValue) (string, string) {
	t.Helper()
	found, err := f.FindFilters(admin(t), connect.NewRequest(&glintv1.FindFiltersRequest{ConnectionId: id, Query: sql}))
	if err != nil || found.Msg.Unreadable != "" {
		t.Fatal(err, found)
	}
	for i, v := range values {
		v.Targets = []string{found.Msg.Targets[i].Target}
	}
	res, err := f.RunQuery(admin(t), connect.NewRequest(&glintv1.RunQueryRequest{ConnectionId: id, Query: sql, Filters: values}))
	if err != nil {
		t.Fatal(err)
	}
	if e := res.Msg.GetError(); e != nil {
		return "", e.Message
	}
	var out []string
	for _, row := range res.Msg.GetResult().Rows {
		var cells []string
		for _, v := range row.Values {
			cells = append(cells, v.GetText())
		}
		out = append(out, strings.Join(cells, " "))
	}
	return strings.Join(out, ", "), ""
}

func text(values ...string) *glintv1.FilterValue {
	return &glintv1.FilterValue{Name: "Status", Value: &glintv1.FilterValue_Text{Text: &glintv1.TextValues{Values: values}}}
}

func since(day string) *glintv1.FilterValue {
	return &glintv1.FilterValue{Name: "Period", Value: &glintv1.FilterValue_Time{Time: &glintv1.TimeRange{Range: &glintv1.TimeRange_Absolute{
		Absolute: &glintv1.AbsoluteRange{From: &glintv1.TimeBound{Value: day, Inclusive: true}},
	}}}}
}

func TestBigQueryFilters(t *testing.T) {
	f, shop := newBigQuery(t)
	id := f.create(t)
	f.settle(t, id)
	if got, msg := f.filtered(t, id, orders); got != "paid 4" {
		t.Errorf("as written: %q %s", got, msg)
	}
	if got, msg := f.filtered(t, id, orders, text("refunded", "open"), since("2026-12-10")); got != "open 1, refunded 1" {
		t.Errorf("filtered: %q %s", got, msg)
	}
	requests := shop.Requests()
	if p := requests[len(requests)-1].Params; p["glint_1"].Type != "ARRAY<STRING>" || p["glint_2"].Type != "DATE" {
		t.Errorf("the parameters are %+v", p)
	}

	found, err := f.FindFilters(admin(t), connect.NewRequest(&glintv1.FindFiltersRequest{ConnectionId: id, Query: orders}))
	if err != nil {
		t.Fatal(err)
	}
	listed, err := f.ListFilterValues(admin(t), connect.NewRequest(&glintv1.ListFilterValuesRequest{
		ConnectionId: id, Query: orders, Target: found.Msg.Targets[0].Target,
	}))
	if err != nil || strings.Join(listed.Msg.Values, " ") != "open paid refunded" {
		t.Errorf("the values are %v, %v", listed, err)
	}
	requests = shop.Requests()
	if sql := requests[len(requests)-1].SQL; sql != "SELECT DISTINCT CAST(`status` AS STRING) FROM `shop.orders` WHERE `status` IS NOT NULL ORDER BY 1 LIMIT 501" {
		t.Errorf("listed them with %s", sql)
	}
}

func TestAskingBigQueryForATypeOfTime(t *testing.T) {
	f, shop := newBigQuery(t)
	id := f.create(t)
	f.settle(t, id)
	const sql = "WITH a AS (SELECT 1) SELECT * FROM a WHERE seen >= '2026-01-01'"
	// valid is SQL that BigQuery would run, by what's in it.
	valid := ""
	shop.Answer = func(r bigquerytest.Request) bigquerytest.Answer {
		if r.DryRun && !strings.Contains(r.SQL, valid) {
			return bigquerytest.Answer{Refusal: &bigquerytest.Refusal{Status: 400, Reason: "invalidQuery", Message: "No matching signature"}}
		}
		return bigquerytest.Answer{}
	}
	for test, want := range map[string]string{
		"UNIX_DATE(seen)": "DATE 2026-12-01", "UNIX_SECONDS(seen)": "TIMESTAMP 2026-12-01 00:00:00Z",
		"DATETIME_DIFF(seen, seen": "DATETIME 2026-12-01 00:00:00",
	} {
		valid = test
		if _, msg := f.filtered(t, id, sql, since("2026-12-01")); msg != "" {
			t.Errorf("%s: %s", test, msg)
		}
		requests := shop.Requests()
		if p := requests[len(requests)-1].Params["glint_1"]; p.Type+" "+p.Text != want {
			t.Errorf("%s: sent %+v, want %s", test, p, want)
		}
	}
	valid = "seen >= '2026-01-01'"
	if _, msg := f.filtered(t, id, sql, since("2026-12-01")); !strings.Contains(msg, "The filter “Period” can't be used") {
		t.Errorf("none fits: %q", msg)
	}
}

func TestBigQueryNeedsCanQuery(t *testing.T) {
	f, shop := newBigQuery(t)
	id := f.create(t)
	f.settle(t, id)
	before := len(shop.Requests())
	viewer := auth.WithUser(t.Context(), auth.User{ID: "00000000-0000-0000-0000-000000000002", Role: auth.RoleEditor})
	if _, err := f.RunQuery(viewer, connect.NewRequest(&glintv1.RunQueryRequest{ConnectionId: id, Query: orders})); err == nil {
		t.Error("someone without Can query ran a query")
	}
	if _, err := f.GetSchema(viewer, connect.NewRequest(&glintv1.GetSchemaRequest{ConnectionId: id})); err == nil {
		t.Error("someone without Can query read the schema")
	}
	if n := len(shop.Requests()); n != before {
		t.Errorf("%d queries reached BigQuery", n-before)
	}
}
