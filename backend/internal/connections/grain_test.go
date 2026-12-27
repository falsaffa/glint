package connections_test

import (
	"maps"
	"os"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/source"
	"github.com/falsaffa/glint/backend/internal/source/bigquery/bigquerytest"
)

func groupedBy(unit glintv1.GrainUnit) *glintv1.FilterValue {
	return &glintv1.FilterValue{Name: "Group by", Value: &glintv1.FilterValue_Grain{Grain: &glintv1.TimeGrain{Unit: unit}}}
}

func TestBigQueryGetsATimeGrainAsItsOwnWord(t *testing.T) {
	f, shop := newBigQuery(t)
	id := f.create(t)
	f.settle(t, id)
	// What matters is the SQL that BigQuery is sent.
	shop.Answer = func(bigquerytest.Request) bigquerytest.Answer { return bigquerytest.Answer{} }
	const sql = "SELECT DATE_TRUNC(ordered_on, MONTH) AS month, COUNT(*) AS orders FROM shop.orders GROUP BY DATE_TRUNC(ordered_on, MONTH)"
	for unit, word := range map[glintv1.GrainUnit]string{
		glintv1.GrainUnit_GRAIN_UNIT_DAY: "DAY", glintv1.GrainUnit_GRAIN_UNIT_WEEK: "WEEK(MONDAY)", glintv1.GrainUnit_GRAIN_UNIT_YEAR: "YEAR",
	} {
		if _, msg := f.filtered(t, id, sql, groupedBy(unit)); msg != "" {
			t.Fatalf("%s: %s", word, msg)
		}
		requests := shop.Requests()
		last := requests[len(requests)-1]
		if want := strings.ReplaceAll(sql, "MONTH)", word+")"); last.SQL != want || len(last.Params) != 0 {
			t.Errorf("ran %s with %v, want %s", last.SQL, last.Params, want)
		}
	}
}

// TestLiveTimeGrains runs time grains on the real BigQuery, with `make
// test-bigquery`. Each has to give what the same unit written by hand does.
func TestLiveTimeGrains(t *testing.T) {
	key := os.Getenv("GLINT_TEST_BIGQUERY_KEY")
	if key == "" {
		t.Skip("run this with `make test-bigquery`")
	}
	f := newFixture(t)
	f.Limits = source.Limits{Duration: 30 * time.Second, Rows: 200, Bytes: 1_000_000}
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
	days := map[glintv1.GrainUnit]string{
		glintv1.GrainUnit_GRAIN_UNIT_DAY: "DAY", glintv1.GrainUnit_GRAIN_UNIT_WEEK: "WEEK(MONDAY)", glintv1.GrainUnit_GRAIN_UNIT_MONTH: "MONTH",
		glintv1.GrainUnit_GRAIN_UNIT_QUARTER: "QUARTER", glintv1.GrainUnit_GRAIN_UNIT_YEAR: "YEAR",
	}
	times := maps.Clone(days)
	times[glintv1.GrainUnit_GRAIN_UNIT_SECOND] = "SECOND"
	times[glintv1.GrainUnit_GRAIN_UNIT_MINUTE] = "MINUTE"
	times[glintv1.GrainUnit_GRAIN_UNIT_HOUR] = "HOUR"
	for name, tt := range map[string]struct {
		truncated string
		words     map[glintv1.GrainUnit]string
	}{
		"a date":                       {"DATE_TRUNC(ordered_on, %s)", days},
		"a datetime":                   {"DATETIME_TRUNC(ordered_at, %s)", times},
		"a timestamp":                  {"TIMESTAMP_TRUNC(paid_at, %s)", times},
		"a timestamp, in a zone":       {"TIMESTAMP_TRUNC(paid_at, %s, 'Asia/Tokyo')", times},
		"a timestamp, with date_trunc": {"DATE_TRUNC(paid_at, %s)", times},
		"a timestamp, made a date":     {"DATE(TIMESTAMP_TRUNC(paid_at, %s))", days},
		"a date, with the old names":   {"DATE_TRUNC(DATE(paid_at), %s)", days},
	} {
		for unit, word := range tt.words {
			t.Run(name+" by "+word, func(t *testing.T) {
				t.Parallel()
				query := func(part string) string {
					by := strings.ReplaceAll(tt.truncated, "%s", part)
					return "SELECT " + by + " AS period, COUNT(*) AS orders FROM glint_tests.orders GROUP BY 1 ORDER BY 1"
				}
				// From another unit than the one that's asked for.
				written := "YEAR"
				if word == "YEAR" {
					written = "MONTH"
				}
				got, msg := f.filtered(t, id, query(written), groupedBy(unit))
				want, wantMsg := f.filtered(t, id, query(word))
				if got != want || msg != "" || wantMsg != "" || want == "" {
					t.Errorf("got %q %s, want %q %s", got, msg, want, wantMsg)
				}
			})
		}
	}
}

func TestATimeGrainChangesHowRowsAreGrouped(t *testing.T) {
	f := newFixture(t)
	// 2026-03-02 is a Monday, and 2026-03-08 the Sunday that ends its week.
	f.exec(t, `
		CREATE TABLE sales (id int, sold_at timestamp, total int);
		INSERT INTO sales VALUES
			(1, '2025-12-31 23:00', 1), (2, '2026-01-01 00:00', 2), (3, '2026-03-01 12:00', 4),
			(4, '2026-03-02 09:00', 8), (5, '2026-03-08 23:59:30.5', 16), (6, '2026-04-01 00:00', 32)`)
	id := f.create(t)
	if conn := f.settle(t, id); conn.SyncState != glintv1.SyncState_SYNC_STATE_SUCCEEDED {
		t.Fatalf("connection: %v", conn)
	}
	sql := `SELECT date_trunc('month', sold_at) AS month, sum(total) AS total FROM sales
		WHERE sold_at >= '2025-01-01' GROUP BY date_trunc('month', sold_at) ORDER BY 1`

	found, err := f.FindFilters(admin(t), connect.NewRequest(&glintv1.FindFiltersRequest{ConnectionId: id, Query: sql}))
	if err != nil || len(found.Msg.Targets) != 2 {
		t.Fatalf("finding filters: %v %v", found, err)
	}
	// The condition comes first, wherever the grain is.
	period, grain := found.Msg.Targets[0], found.Msg.Targets[1]
	if period.Kind != glintv1.FilterKind_FILTER_KIND_DATE || grain.Kind != glintv1.FilterKind_FILTER_KIND_TIME_GRAIN ||
		grain.WrittenGrain.GetUnit() != glintv1.GrainUnit_GRAIN_UNIT_MONTH || grain.Column != "sold_at" || grain.Place != "main query" ||
		grain.WrittenQuery != "date_trunc('month', sold_at)" || len(grain.Ranges) != 2 || len(grain.GrainUnits) != 8 ||
		grain.GrainUnits[0] != glintv1.GrainUnit_GRAIN_UNIT_SECOND || len(period.GrainUnits) != 0 {
		t.Fatalf("found %v", found.Msg.Targets)
	}
	for _, r := range grain.Ranges {
		if got := string([]rune(sql)[r.Start:r.End]); got != "'month'" {
			t.Errorf("a range is %q", got)
		}
	}

	// run returns each row as its day and total, or the error.
	run := func(values ...*glintv1.FilterValue) string {
		t.Helper()
		res, err := f.RunQuery(admin(t), connect.NewRequest(&glintv1.RunQueryRequest{ConnectionId: id, Query: sql, Filters: values}))
		if err != nil {
			t.Fatal(err)
		}
		if e := res.Msg.GetError(); e != nil {
			return e.Message
		}
		var rows []string
		for _, row := range res.Msg.GetResult().Rows {
			rows = append(rows, strings.TrimSuffix(*row.Values[0].Text, " 00:00:00")+"="+*row.Values[1].Text)
		}
		return strings.Join(rows, " ")
	}
	by := func(unit glintv1.GrainUnit) *glintv1.FilterValue {
		return &glintv1.FilterValue{Targets: []string{grain.Target}, Name: "Group by", Value: &glintv1.FilterValue_Grain{Grain: &glintv1.TimeGrain{Unit: unit}}}
	}
	tests := []struct {
		name   string
		values []*glintv1.FilterValue
		want   string
	}{
		{"as written", nil, "2025-12-01=1 2026-01-01=2 2026-03-01=28 2026-04-01=32"},
		{
			"by second",
			[]*glintv1.FilterValue{by(glintv1.GrainUnit_GRAIN_UNIT_SECOND)},
			"2025-12-31 23:00:00=1 2026-01-01=2 2026-03-01 12:00:00=4 2026-03-02 09:00:00=8 2026-03-08 23:59:30=16 2026-04-01=32",
		},
		{
			"by minute",
			[]*glintv1.FilterValue{by(glintv1.GrainUnit_GRAIN_UNIT_MINUTE)},
			"2025-12-31 23:00:00=1 2026-01-01=2 2026-03-01 12:00:00=4 2026-03-02 09:00:00=8 2026-03-08 23:59:00=16 2026-04-01=32",
		},
		{
			"by hour",
			[]*glintv1.FilterValue{by(glintv1.GrainUnit_GRAIN_UNIT_HOUR)},
			"2025-12-31 23:00:00=1 2026-01-01=2 2026-03-01 12:00:00=4 2026-03-02 09:00:00=8 2026-03-08 23:00:00=16 2026-04-01=32",
		},
		{"by day", []*glintv1.FilterValue{by(glintv1.GrainUnit_GRAIN_UNIT_DAY)}, "2025-12-31=1 2026-01-01=2 2026-03-01=4 2026-03-02=8 2026-03-08=16 2026-04-01=32"},
		{"by week, from Monday", []*glintv1.FilterValue{by(glintv1.GrainUnit_GRAIN_UNIT_WEEK)}, "2025-12-29=3 2026-02-23=4 2026-03-02=24 2026-03-30=32"},
		{"by month", []*glintv1.FilterValue{by(glintv1.GrainUnit_GRAIN_UNIT_MONTH)}, "2025-12-01=1 2026-01-01=2 2026-03-01=28 2026-04-01=32"},
		{"by quarter", []*glintv1.FilterValue{by(glintv1.GrainUnit_GRAIN_UNIT_QUARTER)}, "2025-10-01=1 2026-01-01=30 2026-04-01=32"},
		{"by year", []*glintv1.FilterValue{by(glintv1.GrainUnit_GRAIN_UNIT_YEAR)}, "2025-01-01=1 2026-01-01=62"},
		{
			"by year, with a period",
			[]*glintv1.FilterValue{by(glintv1.GrainUnit_GRAIN_UNIT_YEAR), {Targets: []string{period.Target}, Value: &glintv1.FilterValue_Time{Time: &glintv1.TimeRange{
				Range: &glintv1.TimeRange_Absolute{Absolute: &glintv1.AbsoluteRange{From: &glintv1.TimeBound{Value: "2026-03-01", Inclusive: true}}},
			}}}},
			"2026-01-01=60",
		},
		{"no unit", []*glintv1.FilterValue{by(glintv1.GrainUnit_GRAIN_UNIT_UNSPECIFIED)}, "A time grain needs a unit of time, from second to year."},
		{
			"any",
			[]*glintv1.FilterValue{{Targets: []string{grain.Target}, Name: "Group by", Value: &glintv1.FilterValue_Any{Any: &glintv1.AnyValue{}}}},
			"The filter “Group by” can't change how sold_at is grouped in the main query. A time grain takes a unit of time, such as day or month.",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := run(tt.values...); got != tt.want {
				t.Errorf("got  %s\nwant %s", got, tt.want)
			}
		})
	}
}
