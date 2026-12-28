package mongodb

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"go.mongodb.org/mongo-driver/v2/bson"
	"go.mongodb.org/mongo-driver/v2/mongo"

	"github.com/falsaffa/glint/backend/internal/source"
	"github.com/falsaffa/glint/backend/internal/testdb"
)

var limits = source.Limits{Duration: 10 * time.Second, Rows: 1000, Bytes: 10 << 20}

func query(t *testing.T, cfg Config, text string) (*source.Result, *source.QueryError) {
	t.Helper()
	result, err := cfg.Query(context.Background(), text, nil, limits)
	var queryErr *source.QueryError
	if errors.As(err, &queryErr) {
		return nil, queryErr
	}
	if err != nil {
		t.Fatal(err)
	}
	return result, nil
}

// cells are a result's rows, with null as <null>.
func cells(r *source.Result) [][]string {
	var out [][]string
	for _, row := range r.Rows {
		var cells []string
		for _, c := range row {
			if c == nil {
				cells = append(cells, "<null>")
			} else {
				cells = append(cells, *c)
			}
		}
		out = append(out, cells)
	}
	return out
}

func columns(r *source.Result) string {
	var out []string
	for _, c := range r.Columns {
		out = append(out, c.Name+" "+c.Type)
	}
	return strings.Join(out, ", ")
}

func TestResultsKeepEveryValue(t *testing.T) {
	each(t, func(t *testing.T, m *testdb.Mongo) {
		ctx := context.Background()
		id := bson.NewObjectID()
		at := time.Date(2026, 3, 1, 12, 30, 0, 5e6, time.UTC)
		big, _ := bson.ParseDecimal128("12345678901234567890.125")
		docs := []any{
			bson.D{{Key: "_id", Value: id}, {Key: "n", Value: int64(1<<53 + 1)}, {Key: "price", Value: big},
				{Key: "at", Value: bson.NewDateTimeFromTime(at)}, {Key: "ok", Value: true}, {Key: "tags", Value: bson.A{"a", "b"}},
				{Key: "mixed", Value: int32(1)}, {Key: "size", Value: int32(2)}, {Key: "bin", Value: bson.Binary{Data: []byte("hi")}},
				{Key: "ts", Value: bson.Timestamp{T: 1, I: 2}}, {Key: "half", Value: 0.5}},
			bson.D{{Key: "_id", Value: bson.NewObjectID()}, {Key: "mixed", Value: "one"}, {Key: "size", Value: 2.5}},
		}
		if _, err := m.DB().Collection("things").InsertMany(ctx, docs); err != nil {
			t.Fatal(err)
		}
		cfg := configFor(m, m.User("read"))
		r, qerr := query(t, cfg, `{"collection": "things", "pipeline": [{"$sort": {"_id": 1}}]}`)
		if qerr != nil {
			t.Fatal(qerr)
		}
		want := "_id objectId, n long, price decimal, at date, ok bool, tags array, mixed mixed, size double, bin binData, ts bson-timestamp, half double"
		if got := columns(r); got != want {
			t.Errorf("columns: %s", got)
		}
		row := cells(r)[0]
		for i, want := range []string{id.Hex(), "9007199254740993", "12345678901234567890.125", "2026-03-01T12:30:00.005Z",
			"true", `["a","b"]`, "1", "2", "aGk=", `{"$timestamp":{"t":1,"i":2}}`, "0.5"} {
			if row[i] != want {
				t.Errorf("%s is %s, want %s", r.Columns[i].Name, row[i], want)
			}
		}
		// A missing field is null, and nothing is filled in or dropped.
		if second := cells(r)[1]; second[1] != "<null>" || second[6] != "one" || second[7] != "2.5" || len(cells(r)) != 2 {
			t.Errorf("second: %v", second)
		}
	})
}

func TestAGroupsObjectIdBecomesColumns(t *testing.T) {
	each(t, func(t *testing.T, m *testdb.Mongo) {
		ctx := context.Background()
		var docs []any
		for i := range 6 {
			docs = append(docs, bson.D{{Key: "region", Value: []string{"north", "south"}[i%2]},
				{Key: "at", Value: bson.NewDateTimeFromTime(time.Date(2026, time.Month(1+i%3), 2, 0, 0, 0, 0, time.UTC))},
				{Key: "total", Value: int32(i)}})
		}
		if _, err := m.DB().Collection("orders").InsertMany(ctx, docs); err != nil {
			t.Fatal(err)
		}
		r, qerr := query(t, configFor(m, m.User("read")), `{"collection": "orders", "pipeline": [
  {"$group": {"_id": {"region": "$region", "month": {"$dateTrunc": {"date": "$at", "unit": "month"}}}, "total": {"$sum": "$total"}}},
  {"$sort": {"_id.region": 1, "_id.month": 1}},
  {"$limit": 2}
]}`)
		if qerr != nil {
			t.Fatal(qerr)
		}
		if got := columns(r); got != "_id.region string, _id.month date, total int" {
			t.Errorf("columns: %s", got)
		}
		if got := fmt.Sprint(cells(r)); got != "[[north 2026-01-01T00:00:00Z 0] [north 2026-02-01T00:00:00Z 4]]" {
			t.Errorf("rows: %s", got)
		}
	})
}

func TestStagesAreAllowedByName(t *testing.T) {
	each(t, func(t *testing.T, m *testdb.Mongo) {
		// Even a user that may write can't write through Glint.
		cfg := configFor(m, m.User("readWrite"))
		for _, c := range []struct{ pipeline, message, at string }{
			{`[{"$out": "copy"}]`, "$out, which writes", `"$out"`},
			{`[{"$merge": {"into": "copy"}}]`, "$merge, which writes", `"$merge"`},
			{`[{"$lookup": {"from": "b", "as": "x", "pipeline": [{"$merge": {"into": "copy"}}]}}]`, "$merge, which writes", `"$merge"`},
			{`[{"$unionWith": {"coll": "b", "pipeline": [{"$out": "copy"}]}}]`, "$out", `"$out"`},
			{`[{"$facet": {"a": [{"$collStats": {}}]}}]`, "$collStats", `"$collStats"`},
			{`[{"$planCacheStats": {}}]`, "other people's queries", `"$planCacheStats"`},
			{`[{"$currentOp": {}}]`, "including other people's", `"$currentOp"`},
			{`[{"$match": {"$expr": {"$function": {"body": "function() { return true }", "args": [], "lang": "js"}}}}]`, "runs JavaScript", `"$function"`},
			{`[{"$group": {"_id": null, "x": {"$accumulator": {}}}}]`, "runs JavaScript", `"$accumulator"`},
			{`[{"$madeUp": {}}]`, `"$madeUp" isn't a stage that Glint runs`, `"$madeUp"`},
			{`[{"$lookup": {"from": {"db": "other", "coll": "b"}, "as": "x", "pipeline": []}}]`, "only this connection's database", `"other"`},
		} {
			text := `{"collection": "a", "pipeline": ` + c.pipeline + `}`
			_, qerr := query(t, cfg, text)
			if qerr == nil || !strings.Contains(qerr.Message, c.message) {
				t.Errorf("%s: %v", c.pipeline, qerr)
				continue
			}
			if at := []rune(text)[qerr.Position-1:]; !strings.HasPrefix(string(at), c.at) {
				t.Errorf("%s points at %q", c.pipeline, string(at))
			}
		}
		if n, _ := m.DB().Collection("copy").CountDocuments(context.Background(), bson.D{}); n != 0 {
			t.Errorf("%d documents were written", n)
		}
	})
}

func TestMongoDBsErrorsHaveTheirCode(t *testing.T) {
	each(t, func(t *testing.T, m *testdb.Mongo) {
		_, qerr := query(t, configFor(m, m.User("read")), `{"collection": "a", "pipeline": [{"$group": {"total": {"$sum": 1}}}]}`)
		if qerr == nil || !strings.Contains(qerr.Message, "_id") || qerr.Code == "" || !strings.Contains(qerr.Detail, qerr.Code) {
			t.Errorf("got %+v", qerr)
		}
	})
}

func TestLimitsCutResultsOff(t *testing.T) {
	each(t, func(t *testing.T, m *testdb.Mongo) {
		ctx := context.Background()
		if _, err := m.DB().Collection("three").InsertMany(ctx, []any{bson.D{{Key: "a", Value: 1}}, bson.D{{Key: "a", Value: 2}}, bson.D{{Key: "a", Value: 3}}}); err != nil {
			t.Fatal(err)
		}
		wide := bson.D{}
		for i := range 600 {
			wide = append(wide, bson.E{Key: fmt.Sprintf("f%d", i), Value: i})
		}
		if _, err := m.DB().Collection("wide").InsertOne(ctx, wide); err != nil {
			t.Fatal(err)
		}
		cfg := configFor(m, m.User("read"))
		r, err := cfg.Query(ctx, `{"collection": "three", "pipeline": []}`, nil, source.Limits{Duration: 10 * time.Second, Rows: 2, Bytes: 1 << 20})
		if err != nil || len(r.Rows) != 2 || !r.Truncated {
			t.Errorf("rows: %+v, %v", r, err)
		}
		// Too many fields are cut off too.
		r, qerr := query(t, cfg, `{"collection": "wide", "pipeline": []}`)
		if qerr != nil || len(r.Columns) != mostColumns || !r.Truncated || r.Columns[0].Name != "_id" {
			t.Errorf("columns: %d, %v", len(r.Columns), qerr)
		}
	})
}

// The driver can give up just before the deadline, when it expects the
// answer to take longer than what's left. That's still the time limit.
func TestTheDriverStoppingEarlyIsTheTimeLimit(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Hour)
	defer cancel()
	early := fmt.Errorf("incomplete read of message header: %w: client timed out waiting for server response", context.DeadlineExceeded)
	if !timedOut(ctx, early) {
		t.Error("the driver's early stop isn't the time limit")
	}
	if timedOut(ctx, errors.New("connection refused")) {
		t.Error("another error is the time limit")
	}
	if timedOut(ctx, mongo.CommandError{Code: 13, Message: "not authorized"}) {
		t.Error("a refused command is the time limit")
	}
	if !timedOut(ctx, mongo.CommandError{Code: codeTimedOut}) {
		t.Error("MongoDB's own MaxTimeMSExpired isn't the time limit")
	}
}

func TestTheTimeLimitStopsTheQueryInMongoDB(t *testing.T) {
	each(t, func(t *testing.T, m *testdb.Mongo) {
		ctx := context.Background()
		var docs []any
		for i := range 3000 {
			docs = append(docs, bson.D{{Key: "n", Value: i}})
		}
		if _, err := m.DB().Collection("many").InsertMany(ctx, docs); err != nil {
			t.Fatal(err)
		}
		cfg := configFor(m, m.User("read"))
		// Slow: every document with every other, nine million in all.
		slow := `{"collection": "many", "pipeline": [{"$lookup": {"from": "many", "as": "all", "pipeline": []}}, {"$unwind": "$all"}, {"$count": "n"}]}`
		started := time.Now()
		_, err := cfg.Query(context.Background(), slow, nil, source.Limits{Duration: 300 * time.Millisecond, Rows: 10, Bytes: 1 << 20})
		var qerr *source.QueryError
		if !errors.As(err, &qerr) || !strings.Contains(qerr.Message, "longer than 300ms") || time.Since(started) > 3*time.Second {
			t.Fatalf("got %v after %s", err, time.Since(started))
		}
		// And nothing of Glint's is still running.
		deadline := time.Now().Add(3 * time.Second)
		for {
			cursor, err := m.DB().Client().Database("admin").Aggregate(context.Background(),
				bson.A{bson.D{{Key: "$currentOp", Value: bson.D{{Key: "allUsers", Value: true}}}}, bson.D{{Key: "$match", Value: bson.D{{Key: "command.comment", Value: comment}}}}})
			if err != nil {
				t.Fatal(err)
			}
			var running []bson.M
			if err := cursor.All(context.Background(), &running); err != nil {
				t.Fatal(err)
			}
			if len(running) == 0 {
				break
			}
			if time.Now().After(deadline) {
				t.Fatalf("still running: %v", running)
			}
			time.Sleep(100 * time.Millisecond)
		}
	})
}
