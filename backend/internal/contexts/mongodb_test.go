package contexts_test

import (
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"
	"go.mongodb.org/mongo-driver/v2/bson"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/source/mongodb"
	"github.com/falsaffa/glint/backend/internal/testdb"
)

func TestASegmentOnMongoDB(t *testing.T) {
	f := newFixture(t)
	m := testdb.NewMongos(t)[1]
	if _, err := m.DB().Collection("orders").InsertMany(t.Context(), []any{
		bson.D{{Key: "status", Value: "paid"}, {Key: "total", Value: int32(120)}},
		bson.D{{Key: "status", Value: "refunded"}},
	}); err != nil {
		t.Fatal(err)
	}
	shop := f.connect("Shop", mongodb.Config{
		Address: m.Address, Username: m.User("read"), Password: testdb.MongoPassword, Database: m.Database,
		AuthDatabase: m.Database, TLS: mongodb.TLSOff, ReadFrom: mongodb.ReadPrimary, MaxQueries: 4,
	})
	in := &glintv1.ContextInput{
		Type: segment, Name: "Paid order", Meaning: "An order that was paid for.", ConnectionIds: []string{shop},
		Segments: []*glintv1.ContextSegment{{ConnectionId: shop, Table: "orders", Condition: `{"status": "paid", "total": {"$gt": 0}}`}},
	}
	saved := f.mustCreate(in)
	if seg := saved.Entry.Segments[0]; seg.Table != m.Database+".orders" {
		t.Errorf("got %v", seg)
	}
	counted, err := f.CountSegment(f.ada, connect.NewRequest(&glintv1.CountSegmentRequest{Segment: saved.Entry.Segments[0]}))
	if err != nil || counted.Msg.Matching != 1 || counted.Msg.Total != 2 {
		t.Errorf("counted %v: %v", counted, err)
	}

	// After a query, the segment is about the collection it read, and says whether the query has its condition.
	for query, notFound := range map[string]bool{
		`{"collection": "orders", "pipeline": [{"$match": {"total": {"$gt": 0.0}, "status": "paid"}}, {"$count": "n"}]}`: false,
		`{"collection": "orders", "pipeline": [{"$match": {"status": "paid"}}]}`:                                         true,
	} {
		found, err := f.ForSQL(f.ada, shop, query)
		if err != nil || len(found) != 1 || found[0].Name != "Paid order" || found[0].ConditionNotFound != notFound {
			t.Errorf("%s: %v, %v", query, found, err)
		}
	}

	in.Name = "Refund"
	in.Segments[0].Condition = "status = 'refunded'"
	if _, err := f.create(in); err == nil || !strings.Contains(err.Error(), "Glint couldn't read the condition") {
		t.Errorf("SQL was taken as a condition: %v", err)
	}
	in.Segments[0].Condition = `[{"status": "refunded"}]`
	wantCode(t, func() error { _, err := f.create(in); return err }(), connect.CodeInvalidArgument, `as it goes in $match, such as {"status": "active"}`)
}

// A metric on MongoDB is a pipeline, saved with its date filter, and answers for a period as on SQL.
func TestAMetricOnMongoDB(t *testing.T) {
	f := newFixture(t)
	f.Connections.Now = func() time.Time { return time.Date(2026, 2, 20, 12, 0, 0, 0, time.UTC) }
	m := testdb.NewMongos(t)[1]
	paid := func(day string, cents int32) bson.D {
		at, err := time.Parse(time.DateOnly, day)
		if err != nil {
			t.Fatal(err)
		}
		return bson.D{{Key: "paid_on", Value: at}, {Key: "cents", Value: cents}}
	}
	if _, err := m.DB().Collection("orders").InsertMany(t.Context(), []any{
		paid("2025-12-30", 900), paid("2026-01-05", 1000), paid("2026-01-20", 250), paid("2026-02-02", 500),
	}); err != nil {
		t.Fatal(err)
	}
	shop := f.connect("Shop", mongodb.Config{
		Address: m.Address, Username: m.User("read"), Password: testdb.MongoPassword, Database: m.Database,
		AuthDatabase: m.Database, TLS: mongodb.TLSOff, ReadFrom: mongodb.ReadPrimary, MaxQueries: 4,
	})
	sales := f.mustCreate(f.monthly(shop, `{"collection": "orders", "pipeline": [
		{"$match": {"paid_on": {"$gte": {"$date": "2026-01-01T00:00:00Z"}}}},
		{"$group": {"_id": {"$dateTrunc": {"date": "$paid_on", "unit": "month"}}, "sales": {"$sum": {"$divide": ["$cents", 100]}}}},
		{"$sort": {"_id": 1}},
		{"$project": {"_id": 0, "month": "$_id", "sales": 1}}]}`))

	got := f.run(f.ada, &glintv1.RunMetricRequest{Id: sales.Id, CompareTotal: "17.50"})
	if len(got.GetResult().Rows) != 2 || got.Metric.By != "month" || got.Metric.Total != "17.5" || got.Metric.Unfinished != "2026-02-01" {
		t.Errorf("got %v", got)
	}
	if c := got.ComparedTotal; c == nil || !strings.HasPrefix(c.Difference, "0.0") {
		t.Errorf("got %v", c)
	}
	// The period takes the place of the $match's date.
	got = f.run(f.ada, &glintv1.RunMetricRequest{Id: sales.Id, Period: between("2025-12-01", "2026-01-01")})
	if rows := got.GetResult().Rows; len(rows) != 1 || rows[0].Values[0].GetText() != "9" || rows[0].Values[1].GetText() != "2025-12-01T00:00:00Z" {
		t.Errorf("got %v", got)
	}
}
