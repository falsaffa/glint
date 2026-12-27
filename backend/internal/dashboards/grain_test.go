package dashboards_test

import (
	"strings"
	"testing"

	"connectrpc.com/connect"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
)

func TestADashboardFilterChangesItsChartsTimeGrains(t *testing.T) {
	f := newFixture(t)
	ctx := f.signIn(t, "ada")
	conn := f.connection(t, "Shop")
	const (
		grainFilter = "3c2b1a09-8f7e-4d6c-9b5a-4f3e2d1c0b9a"
		groupBy     = "7e6d5c4b-3a29-4180-9f8e-7d6c5b4a3928"
	)
	byMonth := func(title, id string, column int32) *glintv1.DashboardChart {
		c := chart(title, conn, column, 0, 8, 8)
		c.Id = id
		c.Query = "SELECT date_trunc('month', created_at) AS month, count(*) FROM orders WHERE status = 'paid' GROUP BY 1"
		c.Filters = []*glintv1.ChartFilter{
			{Id: grainFilter, Name: "Group by", Kind: glintv1.FilterKind_FILTER_KIND_TIME_GRAIN, Targets: []string{"main/grain/created_at"}},
			{Id: textFilter, Name: "Status", Kind: glintv1.FilterKind_FILTER_KIND_TEXT, Targets: []string{"main/where/status"}},
		}
		return c
	}
	grain := func(unit glintv1.GrainUnit) *glintv1.FilterValue {
		return &glintv1.FilterValue{Value: &glintv1.FilterValue_Grain{Grain: &glintv1.TimeGrain{Unit: unit}}}
	}
	input := func(change func(f *glintv1.DashboardFilter)) *glintv1.DashboardInput {
		filter := &glintv1.DashboardFilter{
			Id: groupBy, Name: "Group by", Kind: glintv1.FilterKind_FILTER_KIND_TIME_GRAIN, StartsAs: grain(glintv1.GrainUnit_GRAIN_UNIT_WEEK),
			Links: []*glintv1.FilterLink{{ChartId: newA, FilterId: grainFilter}, {ChartId: newB, FilterId: grainFilter}},
		}
		change(filter)
		return &glintv1.DashboardInput{
			Name: "Sales", Charts: []*glintv1.DashboardChart{byMonth("A", newA, 0), byMonth("B", newB, 8)},
			Filters: []*glintv1.DashboardFilter{filter},
		}
	}
	folder := f.myFolder(t, ctx)
	d := f.create(t, ctx, folder, input(func(*glintv1.DashboardFilter) {}))
	fs := d.Filters
	if len(fs) != 1 || fs[0].Kind != glintv1.FilterKind_FILTER_KIND_TIME_GRAIN || len(fs[0].Links) != 2 ||
		fs[0].StartsAs.GetGrain().GetUnit() != glintv1.GrainUnit_GRAIN_UNIT_WEEK {
		t.Fatalf("got filters %v", fs)
	}

	res, err := f.RunDashboardChart(ctx, connect.NewRequest(&glintv1.RunDashboardChartRequest{
		DashboardId: d.Id, ChartId: d.Charts[1].Id,
		Filters: []*glintv1.DashboardFilterValue{{FilterId: groupBy, Value: grain(glintv1.GrainUnit_GRAIN_UNIT_YEAR)}},
	}))
	if err != nil || res.Msg.GetError() != nil {
		t.Fatalf("got %v, %v", res, err)
	}
	r := f.runner.runs[len(f.runner.runs)-1]
	if len(r.values) != 1 || r.values[0].Targets[0] != "main/grain/created_at" || r.values[0].GetGrain().GetUnit() != glintv1.GrainUnit_GRAIN_UNIT_YEAR {
		t.Errorf("chart B ran with %v", r.values)
	}

	bad := map[string]struct {
		change func(f *glintv1.DashboardFilter)
		want   string
	}{
		"starting as any": {
			func(f *glintv1.DashboardFilter) {
				f.StartsAs = &glintv1.FilterValue{Value: &glintv1.FilterValue_Any{Any: &glintv1.AnyValue{}}}
			},
			"starts as another kind of value",
		},
		"starting as no unit": {
			func(f *glintv1.DashboardFilter) { f.StartsAs = grain(glintv1.GrainUnit_GRAIN_UNIT_UNSPECIFIED) },
			"starts as a value Glint can't use. A time grain needs a unit of time",
		},
		"linked to a filter": {
			func(f *glintv1.DashboardFilter) { f.Links[0].FilterId = textFilter },
			"can't change “Status” on “A”, which is another kind of filter",
		},
	}
	for name, tt := range bad {
		_, err := f.CreateDashboard(ctx, connect.NewRequest(&glintv1.CreateDashboardRequest{FolderId: folder, Input: input(tt.change)}))
		if connect.CodeOf(err) != connect.CodeInvalidArgument || !strings.Contains(err.Error(), tt.want) {
			t.Errorf("%s: got %v", name, err)
		}
	}
}
