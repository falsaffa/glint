package pipeline

import (
	"strings"
	"testing"
)

func TestReadKeepsWhereEachValueIs(t *testing.T) {
	text := `{"collection": "orders", "pipeline": [{"$match": {"status": "paid", "total": 10}}]}`
	q, err := Read(text)
	if err != nil {
		t.Fatal(err)
	}
	if q.Collection != "orders" || len(q.Stages()) != 1 {
		t.Fatalf("got %+v", q)
	}
	stage := q.Stages()[0]
	if got := text[stage.Start:stage.End]; got != `{"$match": {"status": "paid", "total": 10}}` {
		t.Errorf("the stage is %q", got)
	}
	match := stage.Get("$match")
	status, total := match.Fields[0], match.Get("total")
	if text[status.KeyStart:status.KeyEnd] != `"status"` || status.Value.Text != "paid" || text[status.Value.Start:status.Value.End] != `"paid"` {
		t.Errorf("status: %+v", status)
	}
	if total.Kind != Number || total.Text != "10" || text[total.Start:total.End] != "10" {
		t.Errorf("total: %+v", total)
	}
}

func TestReadRefusesWhatIsntOneQuery(t *testing.T) {
	for _, c := range []struct{ text, message, at string }{
		{`{"collection": "a", "pipeline": [], "collection": "b"}`, `"collection" is here twice`, `"collection": "b"`},
		{`{"collection": "a", "pipeline": []} {"collection": "b"}`, "There's more after it", `{"collection": "b"}`},
		{`{"collection": "a", "pipeline": [{"$match": {}, "$sort": {"a": 1}}]}`, "Put each stage in its own", `"$sort"`},
		{`{"collection": "a", "pipeline": [{"match": {}}]}`, "starts with $", `"match"`},
		{`{"collection": "a", "pipeline": [{"$match": {"at": {"$date": "2026-01-01"}}}]}`, `{"$date": "2026-01-01T00:00:00Z"}`, `"2026-01-01"`},
		{`{"collection": "a", "pipeline": {}}`, "list of stages", `{}}`},
		{`{"collection": "a"}`, `Add a "pipeline"`, `{"collection"`},
		{`{"pipeline": [{"$match": {}}]}`, `Add the "collection"`, `{"pipeline"`},
		{`{"collection": "a", "filter": {}, "pipeline": []}`, `not "filter"`, `"filter"`},
		{`[{"$match": {}}]`, "Name the collection", `[{`},
		{`{"collection": "a", "pipeline": [{"$match": {"a": 1,}}]}`, "isn't valid JSON", `}}]}`},
		{`{"collection": "a", "pipeline": [`, "ends too soon", ``},
	} {
		_, err := Read(c.text)
		if err == nil || !strings.Contains(err.Message, c.message) {
			t.Errorf("%s: got %v, want %q", c.text, err, c.message)
			continue
		}
		if !strings.HasPrefix(c.text[err.Offset:], c.at) {
			t.Errorf("%s: points at %q, want %q", c.text, c.text[err.Offset:], c.at)
		}
	}
}

func TestADocumentsPipelineNeedsNoCollection(t *testing.T) {
	q, err := Read(`{"pipeline": [{"$documents": [{"a": 1}]}]}`)
	if err != nil || q.Collection != "" {
		t.Errorf("got %+v, %v", q, err)
	}
}

func TestPositionsCountCharacters(t *testing.T) {
	text := `{"collection": "café", "pipeline": [{"$match": {"a": 1}}], "x": 1}`
	_, err := Read(text)
	if err == nil {
		t.Fatal("read")
	}
	// é is two bytes and one character.
	if got, want := err.Position(text), int32(strings.Index(text, `"x"`)); got != want {
		t.Errorf("position %d, want %d", got, want)
	}
}

func TestAShellQueryIsShownAsJSON(t *testing.T) {
	_, err := Read(`db.orders.aggregate([
  // Paid ones
  { $match: { status: 'paid', created_at: { $gte: ISODate("2026-01-01") }, _id: { $ne: ObjectId("65a1b2c3d4e5f60718293a4b") } } },
  { $group: { _id: "$region", total: { $sum: NumberDecimal("1.5") }, n: { $sum: NumberLong(1) }, }, },
]);`)
	want := `{
  "collection": "orders",
  "pipeline": [
    {
      "$match": {
        "status": "paid",
        "created_at": {
          "$gte": {
            "$date": "2026-01-01T00:00:00Z"
          }
        },
        "_id": {
          "$ne": {
            "$oid": "65a1b2c3d4e5f60718293a4b"
          }
        }
      }
    },
    {
      "$group": {
        "_id": "$region",
        "total": {
          "$sum": {
            "$numberDecimal": "1.5"
          }
        },
        "n": {
          "$sum": {
            "$numberLong": "1"
          }
        }
      }
    }
  ]
}`
	if err == nil || err.Message != "Write the query as JSON, rather than as in MongoDB's shell." || err.Hint != "As JSON, it's:\n"+want {
		t.Errorf("got %+v", err)
	}
	_, err = Read(`db.getCollection("orders").find({status: "paid"}, {total: 1})`)
	if err == nil || !strings.Contains(err.Hint, `"$match": {`) || !strings.Contains(err.Hint, `"$project": {`) || !strings.Contains(err.Hint, `"collection": "orders"`) {
		t.Errorf("find: %+v", err)
	}
	// What it can't write as JSON, it only explains.
	_, err = Read(`db.orders.aggregate([{ $match: { at: new Date() } }])`)
	if err == nil || err.Hint != "" || !strings.Contains(err.Message, `such as {"collection"`) {
		t.Errorf("unknown: %+v", err)
	}
}
