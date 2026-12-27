package contexts_test

import (
	"slices"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/source/clickhouse"
	"github.com/falsaffa/glint/backend/internal/source/clickhouse/clickhousetest"
)

// events is a connection to a new ClickHouse database, with companies that were
// saved again whenever they changed, and their orders.
func (f *fixture) events(db *clickhousetest.Database) string {
	f.t.Helper()
	db.Exec(f.t,
		"CREATE TABLE companies (id UInt32, status String, version UInt32) ENGINE = ReplacingMergeTree(version) ORDER BY id",
		// Two inserts, so that the same company is in two parts.
		"SYSTEM STOP MERGES companies",
		"INSERT INTO companies VALUES (1, 'trial', 1), (2, 'active', 1), (3, 'active', 1)",
		"INSERT INTO companies VALUES (1, 'active', 2), (2, 'active', 2), (3, 'left', 2)",
		"CREATE TABLE orders (id UInt32, company_id UInt32, total Decimal(9, 2), paid_on Date) ENGINE = MergeTree ORDER BY id",
		"INSERT INTO orders VALUES (1, 1, 10, '2026-01-05'), (2, 1, 5, '2026-02-05')")
	return f.connect("Events", clickhouse.Config{
		Host: db.Host, Port: db.Port, Database: db.Name, Username: db.User(f.t, "", "SELECT ON "+db.Name+".*"),
		Password: clickhousetest.Password, SSLMode: "disable", MaxQueries: 8,
	})
}

func TestClickHouse(t *testing.T) {
	clickhousetest.OnEach(t, func(t *testing.T, db *clickhousetest.Database) {
		f := newFixture(t)
		id := f.events(db)
		seg := &glintv1.ContextSegment{ConnectionId: id, Table: "companies", Condition: "status = 'active' -- now"}
		in := &glintv1.ContextInput{Type: segment, Name: "Customer", Meaning: "A company that pays.", Everywhere: true, Segments: []*glintv1.ContextSegment{seg}}
		if e := f.mustCreate(in); e.Entry.Segments[0].Table != db.Name+".companies" {
			t.Errorf("got %v", e)
		}
		// Every company is there twice, and only 1 and 2 are active now.
		count := func(table, condition string) (matching, total int64) {
			t.Helper()
			res, err := f.CountSegment(f.ada, connect.NewRequest(&glintv1.CountSegmentRequest{
				Segment: &glintv1.ContextSegment{ConnectionId: id, Table: table, Condition: condition},
			}))
			if err != nil {
				t.Fatal(err)
			}
			return res.Msg.Matching, res.Msg.Total
		}
		if matching, total := count("companies", "status = 'active' -- now"); matching != 2 || total != 3 {
			t.Errorf("got %d of %d", matching, total)
		}
		if matching, total := count("orders", "total > 5 AND company_id IN (SELECT id FROM companies)"); matching != 1 || total != 2 {
			t.Errorf("got %d of %d", matching, total)
		}

		in.Name = "Other"
		for condition, says := range map[string]string{
			"nonsense = 1":                     "nonsense",
			"status = 5":                       "The condition doesn't run in Events",
			"status = ":                        "Glint couldn't read the condition: there's",
			"true) FORMAT Null --":             "Write only a condition",
			"true) SETTINGS max_threads = (1":  "Write only a condition",
			"true); SYSTEM STOP MERGES --":     "Write only a condition",
			"id IN (SELECT number FROM nope)":  "nope",
			"id = {id:UInt32}":                 "Write only a condition",
			"id IN (SELECT id FROM url('x'))":  "The condition doesn't run in Events",
			"status = 'active' ORDER BY id":    "Glint couldn't read the condition: there's",
			"true UNION ALL SELECT 1 WHERE 1 ": "Glint couldn't read the condition: there's",
		} {
			seg.Condition = condition
			_, err := f.create(in)
			wantCode(t, err, connect.CodeInvalidArgument, says)
		}

		for sql, want := range map[string][]string{
			"SELECT count() FROM companies FINAL":                                             {"Customer, not found"},
			"SELECT count() FROM " + db.Name + ".companies c FINAL WHERE 'active' = c.status": {"Customer"},
			"SELECT uniqIf(id, status = 'active') FROM companies":                             {"Customer"},
			"SELECT count() FILTER (WHERE status = 'active') FROM companies":                  nil,
			"SELECT count() FROM orders":                                                      nil,
		} {
			res, err := f.Connections.RunQuery(auth.WithApp(f.ada, "Claude"), connect.NewRequest(&glintv1.RunQueryRequest{ConnectionId: id, Query: sql}))
			if err != nil || res.Msg.GetError() != nil {
				t.Fatalf("%s: %v, %v", sql, res, err)
			}
			if got := describe(res.Msg.Context); !slices.Equal(got, want) {
				t.Errorf("%s: got %q, want %q", sql, got, want)
			}
		}
	})
}

func TestComparingOnClickHouse(t *testing.T) {
	clickhousetest.OnEach(t, func(t *testing.T, db *clickhousetest.Database) {
		f := newFixture(t)
		f.Connections.Now = func() time.Time { return time.Date(2026, 2, 20, 12, 0, 0, 0, time.UTC) }
		id := f.events(db)
		for _, month := range []string{"toStartOfMonth(paid_on)", "date_trunc('month', paid_on)", "toStartOfMonth(toDateTime(paid_on, 'UTC'))"} {
			sales := f.mustCreate(f.monthly(id, "SELECT "+month+" AS month, sum(total) AS sales FROM orders WHERE paid_on >= '2026-01-01' GROUP BY month ORDER BY month"))
			got := f.run(f.ada, &glintv1.RunMetricRequest{
				Id: sales.Id, CompareTotal: "16", Compare: []*glintv1.NumberToCompare{{At: "2026-01-01", Value: "12.5"}, {At: "2026-02-01", Value: "5"}},
			})
			if len(got.GetResult().Rows) != 2 || got.Metric.By != "month" || got.Metric.Unfinished == "" || got.Metric.Total != "15" && got.Metric.Total != "15.00" || got.NotCompared != "" {
				t.Errorf("%s: got %v", month, got)
			}
			if len(got.Compared) != 2 || !strings.HasPrefix(got.Compared[0].Difference, "2.5") || got.Compared[0].DifferencePercent != "25.0" || got.ComparedTotal.DifferencePercent != "6.7" {
				t.Errorf("%s: got %v", month, got)
			}
			got = f.run(f.ada, &glintv1.RunMetricRequest{Id: sales.Id, Period: between("2026-01-03", "2026-02-01")})
			if len(got.GetResult().Rows) != 1 || got.Metric.By != "month" || len(got.Metric.PartlyCounted) != 1 {
				t.Errorf("%s: got %v", month, got)
			}
			if err := f.archive(f.ada, sales.Id); err != nil {
				t.Fatal(err)
			}
		}
	})
}
