package filters

import (
	"errors"
	"slices"
	"testing"
)

func TestReadingMongoDBCollections(t *testing.T) {
	for _, c := range []struct {
		query string
		want  []Table
	}{
		{mongo(`{"$match": {}}`), []Table{{"shop", "orders"}}},
		{mongo(`{"$lookup": {"from": "refunds", "localField": "_id", "foreignField": "order", "as": "r"}}`), []Table{{"shop", "orders"}, {"shop", "refunds"}}},
		{mongo(`{"$unionWith": "refunds"}`), []Table{{"shop", "orders"}, {"shop", "refunds"}}},
		{mongo(`{"$unionWith": {"coll": "refunds", "pipeline": [{"$match": {"reason": "late"}}]}}`), []Table{{"shop", "orders"}, {"shop", "refunds"}}},
		// A collection that isn't in the synced schema isn't one Glint can say anything about.
		{mongo(`{"$lookup": {"from": "elsewhere", "pipeline": [], "as": "e"}}`), []Table{{"shop", "orders"}}},
		{`{"pipeline": [{"$documents": [{"a": 1}]}]}`, nil},
	} {
		reading, ok := ReadMongo(c.query, webShop)
		if !ok || !slices.Equal(reading.Tables, c.want) {
			t.Errorf("%s: %v, %v", c.query, reading.Tables, ok)
		}
	}
	if _, ok := ReadMongo(`{"collection": "orders", "pipeline": {}}`, webShop); ok {
		t.Error("read a query that isn't one")
	}
}

func TestFindingASegmentsConditionInAPipeline(t *testing.T) {
	orders := Table{"shop", "orders"}
	condition, err := ReadMongoCondition(orders, `{"status": "paid", "total": {"$gte": 10, "$lt": 100}}`)
	if err != nil {
		t.Fatal(err)
	}
	for query, want := range map[string]bool{
		// Spacing, the order of conditions and of operators, and how a number is written don't matter.
		mongo(`{"$match": {"total": {"$lt": 1e2,"$gte": 10.0},   "status": "paid"}}`):                                         true,
		mongo(`{"$match": {"status": "paid"}}`, `{"$sort": {"total": 1}}`, `{"$match": {"total": {"$gte": 10, "$lt": 100}}}`): true,
		mongo(`{"$match": {"$and": [{"status": "paid"}, {"total": {"$gte": 10, "$lt": 100}}], "region": "North"}}`):           true,
		// Only part of it, another value, or after a stage that changes the documents.
		mongo(`{"$match": {"status": "paid"}}`):                                    false,
		mongo(`{"$match": {"status": "sent", "total": {"$gte": 10, "$lt": 100}}}`): false,
		mongo(`{"$group": {"_id": "$status", "total": {"$sum": "$total"}}}`, `{"$match": {"_id": "paid", "status": "paid", "total": {"$gte": 10, "$lt": 100}}}`): false,
		// On another collection.
		`{"collection": "refunds", "pipeline": [{"$match": {"status": "paid", "total": {"$gte": 10, "$lt": 100}}}]}`: false,
	} {
		reading, ok := ReadMongo(query, webShop)
		if !ok || reading.Has(condition) != want {
			t.Errorf("%s: has it is %v", query, !want)
		}
	}
	// In a $lookup's pipeline, it holds on the collection looked up.
	refunds, err := ReadMongoCondition(Table{"shop", "refunds"}, `{"reason": "late"}`)
	if err != nil {
		t.Fatal(err)
	}
	reading, _ := ReadMongo(mongo(`{"$lookup": {"from": "refunds", "pipeline": [{"$match": {"reason": "late"}}], "as": "r"}}`), webShop)
	if !reading.Has(refunds) {
		t.Error("the $lookup's condition wasn't found")
	}
	// Dates compare by their time, however they're written.
	since, _ := ReadMongoCondition(orders, `{"created_at": {"$gte": {"$date": "2026-01-01T00:00:00Z"}}}`)
	reading, _ = ReadMongo(mongo(`{"$match": {"created_at": {"$gte": {"$date": {"$numberLong": "1767225600000"}}}}}`), webShop)
	if !reading.Has(since) {
		t.Error("the date wasn't found")
	}
}

func TestASegmentsConditionIsOneDocument(t *testing.T) {
	orders := Table{"shop", "orders"}
	for _, condition := range []string{`"paid"`, `[{"status": "paid"}]`} {
		if _, err := ReadMongoCondition(orders, condition); !errors.Is(err, ErrNotCondition) {
			t.Errorf("%s: %v", condition, err)
		}
	}
	for _, condition := range []string{
		`{"status": "paid"}}, {"$out": "copy"`,
		`{"status": "paid"} {"x": 1}`,
		`{"at": {"$date": "2026-01-01"}}`,
		`status = 'paid'`,
	} {
		if _, err := ReadMongoCondition(orders, condition); err == nil || errors.Is(err, ErrNotCondition) {
			t.Errorf("%s: %v", condition, err)
		}
	}
	if got := MongoConditionQuery(orders, `{"status": "paid"}`, `{"$limit": 1}`); got != `{"collection": "orders", "pipeline": [{"$match": {"status": "paid"}}, {"$limit": 1}]}` {
		t.Errorf("got %s", got)
	}
}
