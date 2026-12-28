package mongodb

import (
	"context"
	"fmt"
	"testing"
	"time"

	"go.mongodb.org/mongo-driver/v2/bson"

	"github.com/falsaffa/glint/backend/internal/filters"
	"github.com/falsaffa/glint/backend/internal/source"
	"github.com/falsaffa/glint/backend/internal/testdb"
)

// TestFiltersMeanWhatTheyMeanOnSQL runs filters' rewritten queries on
// MongoDB, with documents that MongoDB's own comparisons treat differently
// from SQL's: without the field, or with another type in it.
func TestFiltersMeanWhatTheyMeanOnSQL(t *testing.T) {
	day := func(m time.Month, d int) bson.DateTime {
		return bson.NewDateTimeFromTime(time.Date(2026, m, d, 0, 0, 0, 0, time.UTC))
	}
	docs := []any{
		bson.D{{Key: "n", Value: 1}, {Key: "status", Value: "paid"}, {Key: "total", Value: 10.5}, {Key: "created_at", Value: day(1, 10)}, {Key: "is_test", Value: false}},
		bson.D{{Key: "n", Value: 2}, {Key: "status", Value: "refunded"}, {Key: "total", Value: int32(20)}, {Key: "created_at", Value: day(2, 10)}, {Key: "is_test", Value: true}},
		bson.D{{Key: "n", Value: 3}, {Key: "status", Value: "$password"}, {Key: "total", Value: int64(30)}, {Key: "created_at", Value: day(3, 10)}},
		bson.D{{Key: "n", Value: 4}, {Key: "total", Value: int32(40)}},
		bson.D{{Key: "n", Value: 5}, {Key: "status", Value: `{"$ne": null}`}, {Key: "created_at", Value: day(1, 20)}, {Key: "is_test", Value: nil}},
		// Text where a date and a number go, which $expr would compare.
		bson.D{{Key: "n", Value: 6}, {Key: "total", Value: "40"}, {Key: "created_at", Value: "2026-01-05"}},
	}
	feb := &filters.Bound{Value: "2026-02-01", Inclusive: false}
	tests := []struct {
		name   string
		match  string
		column string
		value  filters.Value
		want   string
	}{
		{"a value like an operator is text", `{"status": "x"}`, "status", filters.Value{Text: &filters.TextValues{Values: []string{`{"$ne": null}`}}}, "[5]"},
		{"a value like a field is text", `{"status": "x"}`, "status", filters.Value{Text: &filters.TextValues{Values: []string{"$password"}}}, "[3]"},
		{"in $expr too", `{"$expr": {"$eq": ["$status", "x"]}}`, "status", filters.Value{Text: &filters.TextValues{Values: []string{"$password"}}}, "[3]"},
		{"none of leaves out documents without the field", `{"status": {"$ne": "x"}}`, "status", filters.Value{Text: &filters.TextValues{Values: []string{"paid"}, Negated: true}}, "[2 3 5]"},
		{"in $expr too", `{"$expr": {"$ne": ["$status", "x"]}}`, "status", filters.Value{Text: &filters.TextValues{Values: []string{"paid"}, Negated: true}}, "[2 3 5]"},
		{"before leaves them out", `{"created_at": {"$lt": {"$date": "2027-01-01T00:00:00Z"}}}`, "created_at", filters.Value{Range: filters.Range{To: feb}}, "[1 5]"},
		{"in $expr too, and text", `{"$expr": {"$lt": ["$created_at", {"$date": "2027-01-01T00:00:00Z"}]}}`, "created_at", filters.Value{Range: filters.Range{To: feb}}, "[1 5]"},
		{"numbers of every type", `{"total": {"$gt": 0}}`, "total", filters.Value{Number: &filters.NumberRange{From: &filters.NumberBound{Value: "15", Inclusive: true}}}, "[2 3 4]"},
		{"but not text, in $expr", `{"$expr": {"$gt": ["$total", 0]}}`, "total", filters.Value{Number: &filters.NumberRange{From: &filters.NumberBound{Value: "15", Inclusive: true}}}, "[2 3 4]"},
		{"a whole number field and a fraction", `{"total": {"$gt": 0}}`, "total", filters.Value{Number: &filters.NumberRange{From: &filters.NumberBound{Value: "10.5", Inclusive: false}}}, "[2 3 4]"},
		{"false or empty", `{"is_test": true}`, "is_test", filters.Value{Bool: &filters.BoolValue{Value: false, OrEmpty: true}}, "[1 3 4 5 6]"},
		{"in $expr too", `{"$expr": {"$eq": ["$is_test", true]}}`, "is_test", filters.Value{Bool: &filters.BoolValue{Value: false, OrEmpty: true}}, "[1 3 4 5 6]"},
		{"true", `{"is_test": false}`, "is_test", filters.Value{Bool: &filters.BoolValue{Value: true}}, "[2]"},
		{"any", `{"status": "x"}`, "status", filters.Value{Any: true}, "[1 2 3 4 5 6]"},
	}
	each(t, func(t *testing.T, m *testdb.Mongo) {
		if _, err := m.DB().Collection("orders").InsertMany(context.Background(), docs); err != nil {
			t.Fatal(err)
		}
		cfg := configFor(m, m.User("read"))
		tables := filters.Tables{{Schema: m.Database, Name: "orders"}: {
			"n": "int", "status": "string", "total": "int 50%, long 25%, double 25%", "created_at": "date", "is_test": "bool, null",
		}}
		for _, tt := range tests {
			t.Run(tt.name, func(t *testing.T) {
				text := `{"collection": "orders", "pipeline": [{"$match": ` + tt.match + `}, {"$sort": {"n": 1}}, {"$project": {"_id": 0, "n": 1}}]}`
				found := filters.FindMongo(text, tables, "UTC")
				for _, target := range found.Targets {
					if target.Column == tt.column {
						tt.value.Targets = []string{target.Key}
					}
				}
				if tt.value.Targets == nil {
					t.Fatalf("no target on %s: %+v", tt.column, found)
				}
				applied, err := filters.Apply(filters.Mongo, text, tables, []filters.Value{tt.value}, time.Now(), time.UTC)
				if err != nil {
					t.Fatal(err)
				}
				var params []source.Param
				for _, p := range applied.Params {
					params = append(params, source.Param{Type: p.Type, Format: func(typ source.Type) (source.Value, error) { return p.Format(typ, time.UTC) }})
				}
				r, err := cfg.Query(context.Background(), applied.SQL, params, limits)
				if err != nil {
					t.Fatalf("%s\n%s", err, applied.SQL)
				}
				var got []string
				for _, row := range cells(r) {
					got = append(got, row[0])
				}
				if fmt.Sprint(got) != tt.want {
					t.Errorf("got %v, want %s, from\n%s", got, tt.want, applied.SQL)
				}
			})
		}
	})
}

func TestAPlaceholderIsOnlyGlints(t *testing.T) {
	each(t, func(t *testing.T, m *testdb.Mongo) {
		_, qerr := query(t, configFor(m, m.User("read")), `{"collection": "orders", "pipeline": [{"$match": {"status": {"$glintParam": 1}}}]}`)
		if qerr == nil || qerr.Message != "A query can't have $glintParam in it: Glint writes it, where a filter's value goes." {
			t.Errorf("got %v", qerr)
		}
	})
}
