package filters

import (
	"testing"
	"time"
)

func TestEdges(t *testing.T) {
	kuwait, err := time.LoadLocation("Asia/Kuwait")
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 24, 22, 30, 0, 0, time.UTC) // 01:30 on the 25th in Kuwait
	tables := Tables{{"public", "orders"}: {"paid_on": "date", "paid_at": "timestamptz"}}
	on := func(value string, inclusive bool) *Bound { return &Bound{Value: value, Inclusive: inclusive} }
	for _, tt := range []struct {
		column   string
		r        Range
		from, to string
	}{
		{"paid_on", Range{AllTime: true}, "", ""},
		{"paid_on", Range{From: on("2026-03-01", true), To: on("2026-04-01", false)}, "2026-03-01T00:00:00", "2026-04-01T00:00:00"},
		{"paid_on", Range{From: on("2026-02-28", false), To: on("2026-03-31", true)}, "2026-03-01T00:00:00", "2026-04-01T00:00:00"},
		// A date is its midnight in a column of times, so this leaves out the 31st.
		{"paid_at", Range{From: on("2026-03-01", true), To: on("2026-03-31", true)}, "2026-03-01T00:00:00", "2026-03-31T00:00:00"},
		{"paid_at", Range{To: on("2026-03-31T23:59:59", true)}, "", "2026-04-01T00:00:00"},
		{"paid_at", Range{From: on("2026-02-28T21:00:00Z", true)}, "2026-03-01T00:00:00", ""},
		{"paid_at", Range{Relative: &Relative{Kind: Last, Count: 1, Unit: Day}}, "2026-12-24T01:30:00", ""},
		{"paid_on", Range{Relative: &Relative{Kind: Last, Count: 1, Unit: Day}}, "2026-12-24T00:00:00", ""},
		{"paid_at", Range{Relative: &Relative{Kind: Previous, Unit: Month}}, "2026-11-01T00:00:00", "2026-12-01T00:00:00"},
	} {
		found := Find(Postgres, "SELECT 1 FROM orders WHERE "+tt.column+" >= '2026-01-01'", tables)
		if len(found.Targets) != 1 {
			t.Fatalf("got %v", found)
		}
		from, to, err := found.Targets[0].Edges(tt.r, tables, now, kuwait)
		if err != nil || from != tt.from || to != tt.to {
			t.Errorf("%s %+v: got %s to %s, %v", tt.column, tt.r, from, to, err)
		}
	}
}
