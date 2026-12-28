package connections_test

import (
	"log/slog"
	"strings"
	"testing"

	"connectrpc.com/connect"
	"go.mongodb.org/mongo-driver/v2/bson"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/filters"
	"github.com/falsaffa/glint/backend/internal/testdb"
)

// newMongo is newFixture with an input for a database on the newest test
// MongoDB, with a collection of orders, read by a user that can only read.
func newMongo(t *testing.T) (*fixture, *testdb.Mongo) {
	t.Helper()
	f, m := newFixture(t), testdb.NewMongos(t)[1]
	_, err := m.DB().Collection("orders").InsertMany(t.Context(), []any{
		bson.D{{Key: "status", Value: "paid"}, {Key: "total", Value: int32(120)}},
		bson.D{{Key: "status", Value: "refunded"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	f.input = &glintv1.ConnectionInput{
		Name: "Shop", Kind: glintv1.ConnectionKind_CONNECTION_KIND_MONGODB,
		Mongodb: &glintv1.MongoInput{
			Address: m.Address, Username: m.User("read"), Password: testdb.MongoPassword,
			Database: m.Database, AuthDatabase: m.Database, Tls: glintv1.MongoTls_MONGO_TLS_OFF,
		},
	}
	return f, m
}

func TestMongoDBConnection(t *testing.T) {
	f, m := newMongo(t)
	tested, err := f.TestConnection(admin(t), connect.NewRequest(&glintv1.TestConnectionRequest{Input: f.input}))
	if err != nil || tested.Msg.CanWrite || tested.Msg.SeesNothing {
		t.Fatalf("test: %v, %v", tested, err)
	}
	id := f.create(t)
	conn := f.settle(t, id)
	want := &glintv1.MongoDetails{
		Address: m.Address, Username: f.input.Mongodb.Username, Database: m.Database, AuthDatabase: m.Database,
		Tls: glintv1.MongoTls_MONGO_TLS_OFF, ReadFrom: glintv1.MongoReadFrom_MONGO_READ_FROM_SECONDARY_PREFERRED,
	}
	if conn.Kind != glintv1.ConnectionKind_CONNECTION_KIND_MONGODB || !proto.Equal(conn.Mongodb, want) ||
		conn.QueriesAtOnce != 8 || conn.SyncError != "" || conn.Host != "" {
		t.Errorf("got %v", conn)
	}
	// AI apps read how to write its queries, since they aren't SQL.
	if !strings.Contains(conn.QueryFormat, `{"collection": "orders", "pipeline": [`) {
		t.Errorf("the connection says its queries are written as %q", conn.QueryFormat)
	}
	schema, tables := f.schema(t, id)
	if want := m.Database + ".orders(_id objectId, status string, total int)"; schema != want {
		t.Errorf("got %s", schema)
	}
	if len(tables) == 1 {
		table := tables[0]
		if table.Kind != glintv1.TableKind_TABLE_KIND_COLLECTION || !table.Columns[0].PrimaryKey {
			t.Errorf("got %v", table)
		}
		if total := table.Columns[2]; total.GetSeen() != 0.5 || !total.Nullable {
			t.Errorf("total is in half the documents: %v", total)
		}
	}
}

func TestAMongoDBWriterIsWarnedAbout(t *testing.T) {
	f, m := newMongo(t)
	f.input.Mongodb.Username = m.User("readWrite")
	tested, err := f.TestConnection(admin(t), connect.NewRequest(&glintv1.TestConnectionRequest{Input: f.input}))
	if err != nil || !tested.Msg.CanWrite {
		t.Errorf("got %v, %v", tested, err)
	}
}

func TestEditingMongoDB(t *testing.T) {
	f, m := newMongo(t)
	id := f.create(t)
	f.settle(t, id)
	update := func(change func(*glintv1.ConnectionInput)) error {
		in := proto.Clone(f.input).(*glintv1.ConnectionInput)
		in.Mongodb.Password = ""
		change(in)
		_, err := f.UpdateConnection(admin(t), connect.NewRequest(&glintv1.UpdateConnectionRequest{Id: id, Input: in}))
		return err
	}
	// The stored password is kept.
	if err := update(func(in *glintv1.ConnectionInput) { in.Name, in.QueriesAtOnce = "Renamed", 3 }); err != nil {
		t.Fatal(err)
	}
	if conn := f.settle(t, id); conn.Name != "Renamed" || conn.QueriesAtOnce != 3 || conn.SyncError != "" {
		t.Errorf("got %v", conn)
	}
	for name, c := range map[string]struct {
		change func(*glintv1.ConnectionInput)
		want   string
	}{
		"another address":      {func(in *glintv1.ConnectionInput) { in.Mongodb.Address = "127.0.0.1:27150" }, "password again"},
		"another replica set":  {func(in *glintv1.ConnectionInput) { in.Mongodb.ReplicaSet = "rs1" }, "password again"},
		"TLS turned on":        {func(in *glintv1.ConnectionInput) { in.Mongodb.Tls = glintv1.MongoTls_MONGO_TLS_REQUIRE }, "password again"},
		"another kind":         {func(in *glintv1.ConnectionInput) { in.Kind = glintv1.ConnectionKind_CONNECTION_KIND_POSTGRES }, "kind can't change"},
		"a path in an address": {func(in *glintv1.ConnectionInput) { in.Mongodb.Address = m.Address + "/shop" }, "host and port"},
		"SRV without checking": {func(in *glintv1.ConnectionInput) {
			in.Mongodb.Address, in.Mongodb.Tls = "mongodb+srv://cluster0.example.invalid", glintv1.MongoTls_MONGO_TLS_REQUIRE
		}, "Choose Verify"},
		"no database":       {func(in *glintv1.ConnectionInput) { in.Mongodb.Database = "" }, "database"},
		"a database's path": {func(in *glintv1.ConnectionInput) { in.Mongodb.Database = "shop/../admin" }, "only the database's name"},
		"too many at once":  {func(in *glintv1.ConnectionInput) { in.QueriesAtOnce = 101 }, "between 1 and 100"},
	} {
		if err := update(c.change); err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: got %v, want %q", name, err, c.want)
		}
	}
}

func TestMongoDBPasswordStaysSecret(t *testing.T) {
	var logs lockedBuffer
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelDebug})))
	defer slog.SetDefault(previous)

	f, _ := newMongo(t)
	id := f.create(t)
	conn := f.settle(t, id)
	f.input.Mongodb.Password = "wrong-" + testdb.MongoPassword[:4]
	_, _ = f.TestConnection(admin(t), connect.NewRequest(&glintv1.TestConnectionRequest{Input: f.input}))

	var stored, changes string
	if err := f.glint.QueryRow(t.Context(), `SELECT c::text || encode(secret_encrypted, 'escape') FROM connections c`).Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if err := f.glint.QueryRow(t.Context(), `SELECT string_agg(changes::text, ' ') FROM audit_events WHERE action = 'connection_created'`).Scan(&changes); err != nil {
		t.Fatal(err)
	}
	response, _ := protojson.Marshal(conn)
	for where, text := range map[string]string{"database": stored, "response": string(response), "logs": logs.String(), "audit log": changes} {
		if strings.Contains(text, testdb.MongoPassword) {
			t.Errorf("the password is in the %s", where)
		}
	}
	for _, setting := range []string{"Address", "Sign-in database", "Read from", "A secondary when there is one", "TLS"} {
		if !strings.Contains(changes, setting) {
			t.Errorf("the audit log doesn't name %q: %s", setting, changes)
		}
	}
}

func TestQueryingMongoDB(t *testing.T) {
	f, _ := newMongo(t)
	id := f.create(t)
	f.settle(t, id)
	result, queryErr := f.query(t, id, `{"collection": "orders", "pipeline": [{"$sort": {"status": 1}}, {"$project": {"_id": 0}}]}`)
	if queryErr != nil {
		t.Fatal(queryErr)
	}
	var got []string
	for _, c := range result.Columns {
		got = append(got, c.Name+" "+c.Type)
	}
	if strings.Join(got, ", ") != "status string, total int" || len(result.Rows) != 2 {
		t.Fatalf("got %v, %v", got, result.Rows)
	}
	if refunded := result.Rows[1].Values; refunded[0].GetText() != "refunded" || refunded[1].Text != nil {
		t.Errorf("a missing total is null: %v", refunded)
	}
	// What Glint won't run says why, and where.
	query := `{"collection": "orders", "pipeline": [{"$out": "copy"}]}`
	_, queryErr = f.query(t, id, query)
	if queryErr == nil || !strings.Contains(queryErr.Message, "writes") || queryErr.Position != int32(strings.Index(query, `"$out"`)+1) {
		t.Errorf("$out: %v", queryErr)
	}
}

func TestMongoDBNeedsCanQuery(t *testing.T) {
	f, _ := newMongo(t)
	id := f.create(t)
	f.settle(t, id)
	viewer := auth.WithUser(t.Context(), auth.User{ID: "00000000-0000-0000-0000-000000000002", Role: auth.RoleEditor})
	if _, err := f.RunQuery(viewer, connect.NewRequest(&glintv1.RunQueryRequest{ConnectionId: id, Query: `{"collection": "orders", "pipeline": []}`})); err == nil {
		t.Error("someone without Can query ran a query")
	}
	if _, err := f.GetSchema(viewer, connect.NewRequest(&glintv1.GetSchemaRequest{ConnectionId: id})); err == nil {
		t.Error("someone without Can query read the schema")
	}
}

func TestFilteringMongoDB(t *testing.T) {
	f, m := newMongo(t)
	if _, err := m.DB().Collection("orders").InsertOne(t.Context(), bson.D{
		{Key: "status", Value: "sent"}, {Key: "total", Value: int32(5)}, {Key: "tags", Value: bson.A{"vip"}},
	}); err != nil {
		t.Fatal(err)
	}
	id := f.create(t)
	f.settle(t, id)
	query := `{"collection": "orders", "pipeline": [{"$match": {"status": "paid", "total": {"$gte": 0}, "tags": "vip"}}, {"$project": {"_id": 0, "status": 1}}]}`
	found, err := f.FindFilters(admin(t), connect.NewRequest(&glintv1.FindFiltersRequest{ConnectionId: id, Query: query}))
	if err != nil {
		t.Fatal(err)
	}
	targets := map[string]*glintv1.FilterTarget{}
	for _, target := range found.Msg.Targets {
		targets[target.Column] = target
	}
	status := targets["status"]
	if len(found.Msg.Targets) != 2 || status == nil || status.Kind != glintv1.FilterKind_FILTER_KIND_TEXT || targets["total"].GetKind() != glintv1.FilterKind_FILTER_KIND_NUMBER {
		t.Fatalf("got %v", found.Msg.Targets)
	}
	if status.Place != "$match of stage 1" || status.WrittenQuery != `"status": "paid"` || status.Ranges[0].Start != int32(strings.Index(query, `"status"`)) {
		t.Errorf("status: %v", status)
	}
	// A field in an array is said to be one.
	if skipped := found.Msg.Skipped; len(skipped) != 1 || skipped[0].Column != "tags" || !strings.Contains(skipped[0].Reason, "array") {
		t.Errorf("skipped: %v", skipped)
	}

	values, err := f.ListFilterValues(admin(t), connect.NewRequest(&glintv1.ListFilterValuesRequest{ConnectionId: id, Query: query, Target: status.Target}))
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(values.Msg.Values, ", "); got != "paid, refunded, sent" || !values.Msg.FromColumn || values.Msg.More {
		t.Errorf("values: %s, %v", got, values.Msg)
	}

	res, err := f.RunQuery(admin(t), connect.NewRequest(&glintv1.RunQueryRequest{ConnectionId: id, Query: query, Filters: []*glintv1.FilterValue{
		{Targets: []string{status.Target}, Value: &glintv1.FilterValue_Text{Text: &glintv1.TextValues{Values: []string{"sent", "refunded"}}}},
		{Targets: []string{targets["total"].Target}, Value: &glintv1.FilterValue_Any{Any: &glintv1.AnyValue{}}},
	}}))
	if err != nil {
		t.Fatal(err)
	}
	if res.Msg.GetError() != nil {
		t.Fatal(res.Msg.GetError())
	}
	rows := res.Msg.GetResult().Rows
	if len(rows) != 1 || rows[0].Values[0].GetText() != "sent" {
		t.Errorf("got %v", rows)
	}
}

func TestMongoDBSteps(t *testing.T) {
	f, _ := newMongo(t)
	id := f.create(t)
	f.settle(t, id)
	query := `{"collection": "orders", "pipeline": [{"$match": {"status": "paid"}}, {"$group": {"_id": "$status", "revenue": {"$sum": "$total"}}}, {"$limit": 5}]}`
	read, err := f.ReadSteps(admin(t), connect.NewRequest(&glintv1.ReadStepsRequest{ConnectionId: id, Query: query}))
	if err != nil {
		t.Fatal(err)
	}
	steps := read.Msg.Steps
	if len(steps) != 3 || steps[1].Kind != "Group" || steps[1].Summary != "by status: sum of total" || steps[1].GetGroup() == nil {
		t.Fatalf("got %v", steps)
	}
	if steps[1].Range.Start != int32(strings.Index(query, `{"$group"`)) {
		t.Errorf("the group is at %v", steps[1].Range)
	}
	// The fields come from the synced schema, and through each step.
	var before, after []string
	for _, field := range read.Msg.FieldsBefore.Fields {
		before = append(before, field.Name+" "+field.Type)
	}
	for _, field := range steps[1].FieldsAfter.Fields {
		after = append(after, field.Name+" "+field.Type)
	}
	if strings.Join(before, ", ") != "_id objectId, status string, total number" || strings.Join(after, ", ") != "_id string, revenue number" {
		t.Errorf("before: %v, after: %v", before, after)
	}
	if unreadable, _ := f.ReadSteps(admin(t), connect.NewRequest(&glintv1.ReadStepsRequest{ConnectionId: id, Query: `{"collection": "orders"}`})); !strings.Contains(unreadable.Msg.Unreadable, "pipeline") {
		t.Errorf("unreadable: %v", unreadable.Msg)
	}

	// Running stops after a step, and drops filters whose conditions are later.
	found, err := f.FindFilters(admin(t), connect.NewRequest(&glintv1.FindFiltersRequest{ConnectionId: id, Query: query}))
	if err != nil || len(found.Msg.Targets) != 1 {
		t.Fatalf("found %v, %v", found, err)
	}
	refunded := &glintv1.FilterValue{Targets: []string{found.Msg.Targets[0].Target}, Value: &glintv1.FilterValue_Text{Text: &glintv1.TextValues{Values: []string{"refunded"}}}}
	for _, c := range []struct {
		step   int32
		values []*glintv1.FilterValue
		want   string
	}{
		{1, nil, "paid"},
		{1, []*glintv1.FilterValue{refunded}, "refunded"},
		{2, nil, "paid 120"},
		{0, nil, "paid 120"},
	} {
		res, err := f.RunQuery(admin(t), connect.NewRequest(&glintv1.RunQueryRequest{ConnectionId: id, Query: query, StopAfterStep: c.step, Filters: c.values}))
		if err != nil || res.Msg.GetError() != nil {
			t.Fatalf("step %d: %v, %v", c.step, err, res.Msg.GetError())
		}
		var got []string
		for _, row := range res.Msg.GetResult().Rows {
			var values []string
			for i, column := range res.Msg.GetResult().Columns {
				if column.Name == "status" || column.Name == "revenue" || column.Name == "_id" && c.step != 1 {
					values = append(values, row.Values[i].GetText())
				}
			}
			got = append(got, strings.Join(values, " "))
		}
		if strings.Join(got, "; ") != c.want {
			t.Errorf("after step %d: %v", c.step, got)
		}
	}
	res, err := f.RunQuery(admin(t), connect.NewRequest(&glintv1.RunQueryRequest{ConnectionId: id, Query: query, StopAfterStep: 4}))
	if err != nil || !strings.Contains(res.Msg.GetError().GetMessage(), "has 3 steps") {
		t.Errorf("step 4: %v, %v", res, err)
	}
}

func TestMongoDBSegments(t *testing.T) {
	f, m := newMongo(t)
	id := f.create(t)
	f.settle(t, id)
	orders := filters.Table{Schema: m.Database, Name: "orders"}
	ctx := admin(t)
	if err := f.CheckCondition(ctx, id, orders, `{"status": "paid", "total": {"$gt": 100}}`); err != nil {
		t.Errorf("a condition was refused: %v", err)
	}
	matching, total, err := f.CountRows(ctx, id, orders, `{"total": {"$exists": true}}`)
	if err != nil || matching != 1 || total != 2 {
		t.Errorf("counted %d of %d: %v", matching, total, err)
	}
	if matching, total, err = f.CountRows(ctx, id, orders, `{"status": "lost"}`); err != nil || matching != 0 || total != 2 {
		t.Errorf("counted %d of %d: %v", matching, total, err)
	}
	for condition, want := range map[string]string{
		`status = 'paid'`:                         "Glint couldn't read the condition",
		`[{"status": "paid"}]`:                    `as it goes in $match, such as {"status": "active"}`,
		`{"$where": "this.status == 'paid'"}`:     "The condition doesn't run in Shop",
		`{"status": "paid"}}, {"$out": "copy"`:    "Glint couldn't read the condition",
		`{"total": {"$gt": {"$numberInt": "x"}}}`: "The condition doesn't run in Shop",
	} {
		if err := f.CheckCondition(ctx, id, orders, condition); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: %v", condition, err)
		}
	}
}
