package connections_test

import (
	"os"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/source"
)

// TestLiveFilters runs filters on the real BigQuery, with `make
// test-bigquery`. Each has to give what the same condition written by hand does.
func TestLiveFilters(t *testing.T) {
	key := os.Getenv("GLINT_TEST_BIGQUERY_KEY")
	if key == "" {
		t.Skip("run this with `make test-bigquery`")
	}
	f := newFixture(t)
	f.Limits = source.Limits{Duration: 30 * time.Second, Rows: 200, Bytes: 1_000_000}
	f.Now = func() time.Time { return time.Date(2026, 3, 15, 20, 0, 0, 0, time.UTC) }
	f.input = &glintv1.ConnectionInput{
		Name: "Live", Kind: glintv1.ConnectionKind_CONNECTION_KIND_BIGQUERY, TimeZone: "Asia/Tokyo",
		Bigquery: &glintv1.BigQueryInput{ServiceAccountKey: key},
	}
	id := f.create(t)
	if conn := f.settle(t, id); conn.SyncError != "" {
		t.Fatal(conn.SyncError)
	}
	if schema, _ := f.schema(t, id); !strings.Contains(schema, "glint_tests.orders(") {
		t.Fatal("the tests' dataset isn't there yet: run the tests again")
	}

	relative := func(kind glintv1.RelativeKind, unit glintv1.TimeUnit, count int32) *glintv1.FilterValue {
		return &glintv1.FilterValue{Name: "Period", Value: &glintv1.FilterValue_Time{Time: &glintv1.TimeRange{Range: &glintv1.TimeRange_Relative{
			Relative: &glintv1.RelativeRange{Kind: kind, Unit: unit, Count: count},
		}}}}
	}
	last30 := relative(glintv1.RelativeKind_RELATIVE_KIND_LAST, glintv1.TimeUnit_TIME_UNIT_DAY, 30)
	previousMonth := relative(glintv1.RelativeKind_RELATIVE_KIND_PREVIOUS, glintv1.TimeUnit_TIME_UNIT_MONTH, 0)
	atLeast := func(n string) *glintv1.FilterValue {
		return &glintv1.FilterValue{Name: "Amount", Value: &glintv1.FilterValue_Number{Number: &glintv1.NumberRange{
			From: &glintv1.NumberBound{Value: n, Inclusive: true},
		}}}
	}
	yes := &glintv1.FilterValue{Name: "Paid", Value: &glintv1.FilterValue_Boolean{Boolean: &glintv1.BoolValue{Value: true, OrEmpty: true}}}

	const (
		table = "SELECT COUNT(*), MIN(id), MAX(id) FROM glint_tests.orders o WHERE "
		cte   = "WITH a AS (SELECT id, status, total, ordered_on AS d, ordered_at AS dt, paid_at AS ts FROM glint_tests.orders) SELECT COUNT(*), MIN(id), MAX(id) FROM a WHERE "
	)
	tests := []struct {
		name, from, where string
		value             *glintv1.FilterValue
		byHand            string
	}{
		{"a date", table, "o.ordered_on >= '2026-01-01'", last30, "ordered_on >= '2026-02-14'"},
		{"a datetime", table, "ordered_at >= '2026-01-01'", last30, "ordered_at >= '2026-02-14 05:00:00'"},
		{"a timestamp", table, "paid_at >= '2026-01-01'", last30, "paid_at >= '2026-02-13 20:00:00+00'"},
		{"a date's month", table, "ordered_on > CURRENT_DATE() AND TRUE", previousMonth, "ordered_on >= '2026-02-01' AND ordered_on < '2026-03-01'"},
		{"a timestamp's month", table, "paid_at > CURRENT_TIMESTAMP()", previousMonth, "paid_at >= '2026-02-01 00:00:00+09' AND paid_at < '2026-03-01 00:00:00+09'"},
		{"a CTE's date", cte, "d >= '2026-01-01'", last30, "d >= '2026-02-14'"},
		{"a CTE's datetime", cte, "dt >= '2026-01-01'", last30, "dt >= '2026-02-14 05:00:00'"},
		{"a CTE's timestamp", cte, "ts >= '2026-01-01'", last30, "ts >= '2026-02-13 20:00:00+00'"},
		{"a CTE's datetime, compared with a date", cte, "dt >= CURRENT_DATE()", last30, "dt >= '2026-02-14 05:00:00'"},
		{"a CTE's datetime's month", cte, "dt >= CURRENT_DATE()", previousMonth, "dt >= '2026-02-01' AND dt < '2026-03-01'"},
		{"a function's date", table, "DATE(paid_at, 'Asia/Tokyo') >= '2026-01-01'", last30, "DATE(paid_at, 'Asia/Tokyo') >= '2026-02-14'"},
		{"text", table, "status = 'paid'", text("refunded", "it's"), "status = 'refunded'"},
		{"numeric", table, "total > 5", atLeast("100.5"), "total >= 100.5"},
		{"a float", table, "score > 5", atLeast("20.25"), "score >= 20.25"},
		{"an integer", table, "id > 5", atLeast("42"), "id >= 42"},
		{"a CTE's numeric", cte, "total > 5", atLeast("100"), "total >= 100"},
		{"true or empty", table, "is_paid = FALSE", yes, "is_paid"},
		{"inside HAVING", "SELECT status, COUNT(*) FROM glint_tests.orders GROUP BY status HAVING ", "COUNT(id) > 0", atLeast("50"), "COUNT(id) >= 50"},
	}
	t.Run("filters", func(t *testing.T) {
		for _, tt := range tests {
			t.Run(tt.name, func(t *testing.T) {
				t.Parallel()
				got, msg := f.filtered(t, id, tt.from+tt.where, proto.Clone(tt.value).(*glintv1.FilterValue))
				want, wantMsg := f.filtered(t, id, tt.from+tt.byHand)
				if got != want || msg != "" || wantMsg != "" || strings.HasPrefix(want, "0 ") || want == "" {
					t.Errorf("got %q %s, want %q %s", got, msg, want, wantMsg)
				}
			})
		}
	})

	for sql, want := range map[string]string{
		"SELECT COUNT(*) FROM glint_tests.orders WHERE status = 'paid'":                        "paid refunded",
		"SELECT COUNT(*) FROM glint_tests.customers c WHERE c.device.category = 'x'":           "",
		"SELECT COUNT(*) FROM glint_tests.`events_202612*` WHERE _TABLE_SUFFIX = '01' OR TRUE": "",
	} {
		if _, msg := f.filtered(t, id, sql); msg != "" {
			t.Errorf("%s: %s", sql, msg)
		}
		found, err := f.FindFilters(admin(t), connect.NewRequest(&glintv1.FindFiltersRequest{ConnectionId: id, Query: sql}))
		if err != nil || len(found.Msg.Targets) == 0 {
			continue
		}
		listed, err := f.ListFilterValues(admin(t), connect.NewRequest(&glintv1.ListFilterValuesRequest{
			ConnectionId: id, Query: sql, Target: found.Msg.Targets[0].Target,
		}))
		if err != nil || !listed.Msg.FromColumn || (want != "" && strings.Join(listed.Msg.Values, " ") != want) {
			t.Errorf("%s: the values are %v, %v", sql, listed, err)
		}
	}
}
