package contexts_test

import (
	"context"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"
	"github.com/google/uuid"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/filters"
	"github.com/falsaffa/glint/backend/internal/source/bigquery"
	"github.com/falsaffa/glint/backend/internal/source/bigquery/bigquerytest"
)

// monthly is Sales with a date filter, which is what makes it answer for a period.
func (f *fixture) monthly(connectionID, sql string) *glintv1.ContextInput {
	f.t.Helper()
	in := f.sales(connectionID)
	in.Charts[0].Query = sql
	found, err := f.Connections.FindTargets(f.ada, connectionID, sql)
	// One condition, on its date. Its time grain comes after it, and isn't one.
	conditions := slices.DeleteFunc(slices.Clone(found.Targets), func(t filters.Target) bool { return t.Kind == filters.Grain })
	if err != nil || len(conditions) != 1 || found.Targets[0].Kind != filters.Date {
		f.t.Fatalf("got %v, %v", found, err)
	}
	in.Charts[0].Filters = []*glintv1.ChartFilter{{Id: uuid.NewString(), Name: "Paid on", Targets: []string{found.Targets[0].Key}}}
	return in
}

const salesByMonth = `SELECT date_trunc('month', paid_on) AS month, sum(cents) / 100.0 AS sales
	FROM orders WHERE paid_on >= '2026-01-01' GROUP BY 1 ORDER BY 1`

func between(from, to string) *glintv1.TimeRange {
	return &glintv1.TimeRange{Range: &glintv1.TimeRange_Absolute{Absolute: &glintv1.AbsoluteRange{
		From: &glintv1.TimeBound{Value: from, Inclusive: true}, To: &glintv1.TimeBound{Value: to},
	}}}
}

func (f *fixture) run(ctx context.Context, req *glintv1.RunMetricRequest) *glintv1.RunMetricResponse {
	f.t.Helper()
	res, err := f.RunMetric(ctx, connect.NewRequest(req))
	if err != nil {
		f.t.Fatal(err)
	}
	if res.Msg.GetError() != nil {
		f.t.Fatalf("got %v", res.Msg.GetError())
	}
	return res.Msg
}

func TestComparingWithAMetric(t *testing.T) {
	f := newFixture(t)
	f.Connections.Now = func() time.Time { return time.Date(2026, 2, 20, 12, 0, 0, 0, time.UTC) }
	sales := f.mustCreate(f.monthly(f.production, salesByMonth))

	got := f.run(f.ben, &glintv1.RunMetricRequest{
		Id: sales.Id, CompareTotal: "16.00",
		Compare: []*glintv1.NumberToCompare{{At: "2026-01-01", Value: "12.5"}, {At: "2026-02-01", Value: "5"}, {At: "2026-03-01", Value: "1"}},
	})
	facts := got.Metric
	if len(got.GetResult().Rows) != 2 || facts.By != "month" || !strings.HasPrefix(facts.Total, "15.00") || facts.Unfinished != "2026-02-01" || len(facts.PartlyCounted) != 0 || facts.Meaning != "Paid orders, in USD." {
		t.Errorf("got %v", got)
	}
	if got.NotCompared != "" || len(got.Compared) != 3 {
		t.Fatalf("got %v", got)
	}
	if c := got.Compared[0]; c.At != "2026-01-01" || !strings.HasPrefix(c.Difference, "2.50") || c.DifferencePercent != "25.0" {
		t.Errorf("got %v", c)
	}
	// No difference still says so, since results leave out what's empty.
	if c := got.Compared[1]; !strings.HasPrefix(c.Difference, "0.0") || c.DifferencePercent != "0.0" {
		t.Errorf("got %v", c)
	}
	if c := got.Compared[2]; c.Metric != "" || c.Difference != "" || c.Yours != "1" {
		t.Errorf("got %v", c)
	}
	if c := got.ComparedTotal; !strings.HasPrefix(c.Difference, "1.00") || c.DifferencePercent != "6.7" {
		t.Errorf("got %v", c)
	}

	// One month is one row, which alone doesn't say how long it is.
	got = f.run(f.ben, &glintv1.RunMetricRequest{Id: sales.Id, Period: between("2026-01-03", "2026-02-01")})
	if len(got.GetResult().Rows) != 1 || got.Metric.By != "month" || strings.Join(got.Metric.PartlyCounted, " ") != "2026-01-01" {
		t.Errorf("got %v", got)
	}
	got = f.run(f.ben, &glintv1.RunMetricRequest{Id: sales.Id, Period: between("2026-01-01", "2026-02-01")})
	if len(got.Metric.PartlyCounted) != 0 || got.Metric.Unfinished != "" {
		t.Errorf("got %v", got)
	}
	// The metric's rows come even if a number can't be compared.
	got = f.run(f.ben, &glintv1.RunMetricRequest{Id: sales.Id, Compare: []*glintv1.NumberToCompare{{At: "2026-01-01", Value: "12,000"}}})
	if len(got.GetResult().Rows) != 2 || !strings.Contains(got.NotCompared, "only digits") {
		t.Errorf("got %v", got)
	}

	// Saving something else about it keeps how long its periods are.
	changed, err := f.update(sales, 1, func(in *glintv1.ContextInput) { in.Meaning, in.Charts[0].AddsUp = "Money in.", false })
	if err != nil {
		t.Fatal(err)
	}
	got = f.run(f.ben, &glintv1.RunMetricRequest{Id: changed.Id, Period: between("2026-01-03", "2026-02-01"), CompareTotal: "3"})
	if got.Metric.By != "month" || len(got.Metric.PartlyCounted) != 1 || got.Metric.Total != "" || !strings.Contains(got.NotCompared, "don't add up") {
		t.Errorf("got %v", got)
	}
}

func TestShowingAMetric(t *testing.T) {
	f := newFixture(t)
	in := f.monthly(f.production, salesByMonth)
	sales := f.mustCreate(in)
	res, err := f.ShowMetric(f.ben, connect.NewRequest(&glintv1.ShowMetricRequest{Id: sales.Id, Period: between("2026-01-01", "2026-02-01")}))
	if err != nil {
		t.Fatal(err)
	}
	shown := res.Msg.GetChart()
	link, err := url.Parse(shown.GetUrl())
	if err != nil {
		t.Fatal(err)
	}
	if shown.Name != "Sales" || len(shown.Result.Rows) != 1 || res.Msg.Metric.By != "month" || shown.Colors == nil {
		t.Errorf("got %v", res.Msg)
	}
	if link.Path != "/context/"+sales.Id || link.Query().Get("connection") != f.production || link.Query().Get("f."+in.Charts[0].Filters[0].Id) == "" {
		t.Errorf("got %s", link)
	}
	// It's nobody's saved chart, and neither are its rows.
	var charts int
	if err := f.pool.QueryRow(t.Context(), `SELECT (SELECT count(*) FROM charts) + (SELECT count(*) FROM shown_charts)`).Scan(&charts); err != nil || charts != 0 {
		t.Errorf("%d charts, %v", charts, err)
	}

	f.exec(`ALTER TABLE orders RENAME COLUMN cents TO amount`)
	res, err = f.ShowMetric(f.ben, connect.NewRequest(&glintv1.ShowMetricRequest{Id: sales.Id}))
	if err != nil || !strings.Contains(res.Msg.GetError().GetMessage(), "cents") {
		t.Errorf("got %v, %v", res, err)
	}
}

func TestWhichChartAMetricUses(t *testing.T) {
	f := newFixture(t)
	run := func(ctx context.Context, id, connectionID string, period *glintv1.TimeRange) error {
		_, err := f.RunMetric(ctx, connect.NewRequest(&glintv1.RunMetricRequest{Id: id, ConnectionId: connectionID, Period: period}))
		return err
	}
	in := f.sales(f.production)
	one := f.mustCreate(in)
	wantCode(t, run(f.ada, one.Id, f.warehouse, nil), connect.CodeFailedPrecondition, "no chart for Warehouse")
	wantCode(t, run(f.ben, one.Id, f.warehouse, nil), connect.CodePermissionDenied, "Can query")
	wantCode(t, run(f.vera, one.Id, "", nil), connect.CodePermissionDenied, "Can query")
	wantCode(t, run(f.ben, one.Id, uuid.NewString(), nil), connect.CodeFailedPrecondition, "doesn't exist")
	wantCode(t, run(f.ben, uuid.NewString(), "", nil), connect.CodeNotFound, "any more")
	// Its SQL has no dates to change.
	wantCode(t, run(f.ben, one.Id, "", between("2026-01-01", "2026-02-01")), connect.CodeFailedPrecondition, "no date filter")

	word := f.mustCreate(word("ARR"))
	wantCode(t, run(f.ben, word.Id, "", nil), connect.CodeInvalidArgument, "isn't a metric")

	in = f.sales(f.production)
	in.Name = "Refunds"
	in.Charts = append(in.Charts, f.sales(f.warehouse).Charts...)
	two := f.mustCreate(in)
	err := run(f.ada, two.Id, "", nil)
	wantCode(t, err, connect.CodeInvalidArgument, "Production ("+f.production+")")
	wantCode(t, err, connect.CodeInvalidArgument, "Warehouse ("+f.warehouse+")")
	// Ben can query only one of them, so there's nothing to ask.
	if err := run(f.ben, two.Id, "", nil); err != nil {
		t.Error(err)
	}
	if _, err := f.pool.Exec(t.Context(), `DELETE FROM connections WHERE id = $1`, f.production); err != nil {
		t.Fatal(err)
	}
	wantCode(t, run(f.ada, one.Id, "", nil), connect.CodeFailedPrecondition, "was deleted")
}

func TestComparingOnBigQuery(t *testing.T) {
	f := newFixture(t)
	shop := bigquerytest.Shop()
	google := httptest.NewServer(shop)
	t.Cleanup(google.Close)
	f.Connections.Store.BigQueryTestURL = google.URL
	usual := shop.Answer
	shop.Answer = func(r bigquerytest.Request) bigquerytest.Answer {
		if !strings.Contains(r.SQL, "DATE_TRUNC") {
			return usual(r)
		}
		return bigquerytest.Answer{
			Fields: []bigquerytest.Field{{Name: "month", Type: "DATE"}, {Name: "sales", Type: "NUMERIC"}},
			Rows:   [][]any{{"2026-01-01", "1204330"}, {"2026-02-01", "900000.5"}},
		}
	}
	id := f.connect("Cloud", bigquery.Config{Project: bigquerytest.Project, Key: shop.Key(), TestURL: google.URL})
	sales := f.mustCreate(f.monthly(id, "SELECT DATE_TRUNC(ordered_on, MONTH) AS month, COUNT(*) AS sales FROM shop.orders WHERE ordered_on >= '2026-01-01' GROUP BY 1"))
	got := f.run(f.ada, &glintv1.RunMetricRequest{
		Id: sales.Id, Period: between("2026-01-01", "2026-02-15"),
		Compare: []*glintv1.NumberToCompare{{At: "2026-01-01", Value: "1310200"}},
	})
	if len(got.Compared) != 1 || got.Compared[0].Difference != "105870" || got.Compared[0].DifferencePercent != "8.8" || got.Metric.By != "month" || got.Metric.Total != "2104330.5" {
		t.Errorf("got %v", got)
	}
	if strings.Join(got.Metric.PartlyCounted, " ") != "2026-02-01" {
		t.Errorf("got %v", got.Metric.PartlyCounted)
	}
}
