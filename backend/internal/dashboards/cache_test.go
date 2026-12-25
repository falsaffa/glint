package dashboards_test

import (
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/connections"
)

func TestHowLongADashboardsResultsAreKept(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	d := f.create(t, ada, f.myFolder(t, ada), &glintv1.DashboardInput{Name: "Sales", Charts: []*glintv1.DashboardChart{chart("Revenue", f.connection(t, "Shop"), 0, 0, 8, 6)}})
	if d.Settings == nil || d.Settings.CacheMinutes != nil || d.DefaultCacheMinutes != 15 {
		t.Fatalf("a new one: %v, %d", d.Settings, d.DefaultCacheMinutes)
	}
	run := func(refresh bool) connections.Keep {
		t.Helper()
		res, err := f.RunDashboardChart(ada, connect.NewRequest(&glintv1.RunDashboardChartRequest{DashboardId: d.Id, ChartId: d.Charts[0].Id, Refresh: refresh}))
		if err != nil || !res.Msg.RanAt.AsTime().Equal(ranAt) {
			t.Fatalf("got %v, %v", res, err)
		}
		return f.runner.runs[len(f.runner.runs)-1].keep
	}
	want := connections.Keep{For: d.Charts[0].Id, Time: 15 * time.Minute}
	if got := run(false); got != want {
		t.Errorf("got %+v", got)
	}
	want.Refresh = true
	if got := run(true); got != want {
		t.Errorf("refreshing: got %+v", got)
	}

	version := d.Version
	set := func(minutes *int32) error {
		res, err := f.UpdateDashboardSettings(ada, connect.NewRequest(&glintv1.UpdateDashboardSettingsRequest{
			DashboardId: d.Id, Settings: &glintv1.DashboardSettings{CacheMinutes: minutes},
		}))
		// It isn't a save of the dashboard, so nobody editing it is warned.
		if err == nil && (res.Msg.Dashboard.Version != version || len(res.Msg.Dashboard.Charts) != 1) {
			t.Errorf("got %v", res.Msg.Dashboard)
		}
		return err
	}
	for minutes, keep := range map[int32]time.Duration{360: 6 * time.Hour, 0: 0} {
		if err := set(&minutes); err != nil || run(false).Time != keep {
			t.Errorf("%d: got %v, %v", minutes, run(false), err)
		}
	}
	for _, bad := range []int32{-1, 1441} {
		if err := set(&bad); code(err) != connect.CodeInvalidArgument {
			t.Errorf("%d: got %v", bad, err)
		}
	}
	if _, err := f.UpdateDashboardSettings(ada, connect.NewRequest(&glintv1.UpdateDashboardSettingsRequest{DashboardId: d.Id})); code(err) != connect.CodeInvalidArgument {
		t.Errorf("no settings: got %v", err)
	}

	// Saving the dashboard keeps its settings, which aren't part of it.
	six := int32(360)
	if err := set(&six); err != nil {
		t.Fatal(err)
	}
	saved, err := f.UpdateDashboard(ada, connect.NewRequest(&glintv1.UpdateDashboardRequest{Id: d.Id, Version: d.Version, Input: &glintv1.DashboardInput{Name: "Sales", Charts: d.Charts}}))
	if err != nil || saved.Msg.Dashboard.Settings.GetCacheMinutes() != 360 {
		t.Fatalf("after saving: got %v, %v", saved, err)
	}
	version = saved.Msg.Dashboard.Version

	// Without its own, it follows the admins' choice.
	if err := set(nil); err != nil {
		t.Fatal(err)
	}
	if _, err := f.pool.Exec(ada, `UPDATE settings SET dashboard_cache_minutes = 60`); err != nil {
		t.Fatal(err)
	}
	if got := run(false).Time; got != time.Hour {
		t.Errorf("following: got %s", got)
	}

	var changes string
	if err := f.pool.QueryRow(ada, `SELECT string_agg(changes::text, ' ' ORDER BY id) FROM audit_events WHERE action = 'content_changed'`).Scan(&changes); err != nil ||
		!strings.Contains(changes, "Keep results") || !strings.Contains(changes, "As Glint does") || !strings.Contains(changes, "For 6 hours") || !strings.Contains(changes, "Not at all") {
		t.Errorf("the audit log says %s, %v", changes, err)
	}
}

func TestACopyCanHaveTheSameSettings(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	folder := f.myFolder(t, ada)
	create := func(minutes int32) (*glintv1.Dashboard, error) {
		res, err := f.CreateDashboard(ada, connect.NewRequest(&glintv1.CreateDashboardRequest{
			FolderId: folder, Input: &glintv1.DashboardInput{Name: "Copy"}, Settings: &glintv1.DashboardSettings{CacheMinutes: &minutes},
		}))
		if err != nil {
			return nil, err
		}
		return res.Msg.Dashboard, nil
	}
	if d, err := create(0); err != nil || d.Settings.CacheMinutes == nil || *d.Settings.CacheMinutes != 0 {
		t.Errorf("got %v, %v", d, err)
	}
	if _, err := create(2000); code(err) != connect.CodeInvalidArgument {
		t.Errorf("too long: got %v", err)
	}
}

func TestOnlyEditorsChangeADashboardsSettings(t *testing.T) {
	f := newFixture(t)
	ada, ben := f.signIn(t, "ada"), f.signIn(t, "ben")
	d := f.create(t, ada, f.myFolder(t, ada), &glintv1.DashboardInput{Name: "Sales"})
	if err := f.setGrants(ada, d.Id, &glintv1.FolderGrant{Principal: person(ben), Level: viewer}); err != nil {
		t.Fatal(err)
	}
	_, err := f.UpdateDashboardSettings(ben, connect.NewRequest(&glintv1.UpdateDashboardSettingsRequest{DashboardId: d.Id, Settings: &glintv1.DashboardSettings{}}))
	if code(err) != connect.CodePermissionDenied {
		t.Errorf("got %v", err)
	}
}
