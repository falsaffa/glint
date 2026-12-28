package charts_test

import (
	"strings"
	"testing"

	"connectrpc.com/connect"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
)

const byMonthSQL = "SELECT date_trunc('month', created_at) AS month, count(*) AS n FROM orders WHERE status = 'paid' GROUP BY 1"

func groupBy() *glintv1.ChartFilter {
	return &glintv1.ChartFilter{
		Id: "3c2b1a09-8f7e-4d6c-9b5a-4f3e2d1c0b9a", Name: "Group by", Kind: glintv1.FilterKind_FILTER_KIND_TIME_GRAIN,
		Targets: []string{"main/grain/created_at"},
	}
}

func TestATimeGrainIsSavedAndRunLikeAFilter(t *testing.T) {
	f := newFixture(t)
	ctx := f.signIn(t, "ada")
	folderID := f.myFolder(t, ctx)
	conn := f.connection(t, "Shop")
	in := filtered(conn, groupBy())
	in.Query = byMonthSQL

	chart := f.create(t, ctx, folderID, in)
	if fs := chart.Filters; len(fs) != 1 || fs[0].Kind != glintv1.FilterKind_FILTER_KIND_TIME_GRAIN || fs[0].Targets[0] != "main/grain/created_at" {
		t.Fatalf("got filters %v", fs)
	}

	res, err := f.RunChart(ctx, connect.NewRequest(&glintv1.RunChartRequest{ChartId: chart.Id, Filters: []*glintv1.ChartFilterValue{
		{FilterId: groupBy().Id, Value: &glintv1.ChartFilterValue_Grain{Grain: &glintv1.TimeGrain{Unit: glintv1.GrainUnit_GRAIN_UNIT_WEEK}}},
	}}))
	if err != nil || res.Msg.GetError() != nil {
		t.Fatalf("got %v, %v", res, err)
	}
	r := f.runner.runs[len(f.runner.runs)-1]
	if r.sql != byMonthSQL || len(r.values) != 1 || r.values[0].Targets[0] != "main/grain/created_at" ||
		r.values[0].Name != "Group by" || r.values[0].GetGrain().GetUnit() != glintv1.GrainUnit_GRAIN_UNIT_WEEK {
		t.Errorf("ran %+v", r)
	}

	// A time grain changes only a time grain, and a filter only conditions.
	save := func(change func(in *glintv1.ChartInput)) error {
		in := filtered(conn, groupBy())
		in.Query = byMonthSQL
		change(in)
		_, err := f.UpdateChart(ctx, connect.NewRequest(&glintv1.UpdateChartRequest{Id: chart.Id, Version: chart.Version, Input: in}))
		return err
	}
	bad := map[string]struct {
		change func(in *glintv1.ChartInput)
		want   string
	}{
		"a grain for a condition": {
			func(in *glintv1.ChartInput) { in.Filters[0].Targets = []string{"main/where/status"} },
			"The filter “Group by” is for a time grain, and the conditions on status in the main query hold text.",
		},
		"a filter for a grain": {
			func(in *glintv1.ChartInput) { in.Filters[0].Kind = glintv1.FilterKind_FILTER_KIND_DATE },
			"The filter “Group by” is for dates, and the conditions on created_at in the main query hold a time grain.",
		},
		"SQL that no longer groups by time": {
			func(in *glintv1.ChartInput) { in.Query = "SELECT count(*) AS n FROM orders WHERE status = 'paid'" },
			"The filter “Group by” isn't in the SQL any more.",
		},
		"SQL that hides the grain": {
			func(in *glintv1.ChartInput) {
				in.Query = "SELECT to_char(date_trunc('month', created_at), 'YYYY-MM') AS month, count(*) AS n FROM orders GROUP BY 1"
			},
			"The filter “Group by” isn't in the SQL any more.",
		},
	}
	for name, tt := range bad {
		if err := save(tt.change); connect.CodeOf(err) != connect.CodeFailedPrecondition || !strings.Contains(err.Error(), tt.want) {
			t.Errorf("%s: got %v", name, err)
		}
	}
}
