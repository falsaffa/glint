package contexts_test

import (
	"context"
	"slices"
	"testing"

	"connectrpc.com/connect"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/charts"
	"github.com/falsaffa/glint/backend/internal/filters"
	"github.com/falsaffa/glint/backend/internal/search"
)

const (
	archived = glintv1.ContextEvent_CONTEXT_EVENT_ARCHIVED
	restored = glintv1.ContextEvent_CONTEXT_EVENT_RESTORED
)

func (f *fixture) archive(ctx context.Context, id string) error {
	_, err := f.ArchiveContext(ctx, connect.NewRequest(&glintv1.ArchiveContextRequest{Id: id, Reason: "Nobody says it"}))
	return err
}

func (f *fixture) restore(ctx context.Context, id string) error {
	_, err := f.RestoreContext(ctx, connect.NewRequest(&glintv1.RestoreContextRequest{Id: id}))
	return err
}

func (f *fixture) erase(ctx context.Context, id string) error {
	_, err := f.DeleteContext(ctx, connect.NewRequest(&glintv1.DeleteContextRequest{Id: id}))
	return err
}

func (f *fixture) versions(ctx context.Context, id string) []*glintv1.ContextVersion {
	f.t.Helper()
	res, err := f.ListContextVersions(ctx, connect.NewRequest(&glintv1.ListContextVersionsRequest{Id: id}))
	if err != nil {
		f.t.Fatal(err)
	}
	return res.Msg.Versions
}

// lists are the names of the entries in use, and of the archived ones.
func (f *fixture) lists(ctx context.Context) (used, archived []string) {
	f.t.Helper()
	res, err := f.ListContext(ctx, connect.NewRequest(&glintv1.ListContextRequest{}))
	if err != nil {
		f.t.Fatal(err)
	}
	for _, e := range res.Msg.Entries {
		used = append(used, e.Name)
	}
	for _, e := range res.Msg.Archived {
		archived = append(archived, e.Name)
	}
	return used, archived
}

// Whatever reads entries leaves out archived ones. Something new that does
// belongs here.
func TestNothingUsesAnArchivedEntry(t *testing.T) {
	f := newFixture(t)
	app := auth.WithApp(f.ada, "Claude")
	customer, sales := f.mustCreate(f.customer()), f.mustCreate(f.sales(f.production))
	rule := f.mustCreate(&glintv1.ContextInput{Type: note, Name: "Cents", Meaning: "Amounts are in cents.", Everywhere: true})
	likes := f.mustCreate(&glintv1.ContextInput{Type: preference, Name: "Charts", Meaning: "Bars.", Everywhere: true})
	ids := []string{customer.Id, sales.Id, rule.Id, likes.Id}

	// used is every place that has any of them.
	used := func() (places []string) {
		has := func(place string, some bool, err error) {
			t.Helper()
			if err != nil {
				t.Fatalf("%s: %v", place, err)
			}
			if some {
				places = append(places, place)
			}
		}
		found, _ := f.find(app, "", "customer")
		has("find_context", len(found) > 0, nil)
		got, err := f.GetContext(app, connect.NewRequest(&glintv1.GetContextRequest{Ids: ids}))
		has("get_context", err == nil && len(got.Msg.Entries) > 0, err)
		overview, err := f.Overview(app)
		has("definitions", err == nil && len(overview.Definitions) > 0, err)
		has("notes", err == nil && len(overview.Notes) > 0, err)
		has("preferences", err == nil && len(overview.Preferences) > 0, err)
		tables, err := f.ForTables(app, f.production, []filters.Table{{Schema: "public", Name: "companies"}})
		has("a schema", len(tables) > 0, err)
		hints, err := f.ForSQL(app, f.production, "SELECT * FROM companies, orders")
		has("a query's hints", len(hints) > 0, err)
		_, err = f.RunMetric(app, connect.NewRequest(&glintv1.RunMetricRequest{Id: sales.Id}))
		has("run_metric", err == nil, nil)
		_, err = f.ShowMetric(app, connect.NewRequest(&glintv1.ShowMetricRequest{Id: sales.Id}))
		has("show_metric", err == nil, nil)
		results, err := (&search.Service{Store: search.NewStore(f.pool)}).Search(f.ada, connect.NewRequest(&glintv1.SearchRequest{Query: "customer"}))
		has("search", err == nil && len(results.Msg.Results) > 0, err)
		n, err := charts.NewStore(f.pool, nil).Count(t.Context(), f.production)
		has("a connection's charts", n > 0, err)
		list, _ := f.lists(f.ada)
		has("the list", len(list) > 0, nil)
		return places
	}
	if got := used(); len(got) != 12 {
		t.Fatalf("before, only %q have them", got)
	}
	for _, id := range ids {
		if err := f.archive(f.ada, id); err != nil {
			t.Fatal(err)
		}
	}
	if got := used(); len(got) > 0 {
		t.Errorf("%q still have them", got)
	}
	// Nor can one be changed, or suggested about.
	_, err := f.update(customer, 2, func(in *glintv1.ContextInput) { in.Meaning = "Else" })
	wantCode(t, err, connect.CodeNotFound, "archived")
	_, err = f.suggest(f.ben, changed(customer, func(in *glintv1.ContextInput) { in.Meaning = "Else" }))
	wantCode(t, err, connect.CodeNotFound, "archived")
	wantCode(t, f.archive(f.ada, customer.Id), connect.CodeNotFound, "archived")

	for _, id := range ids {
		if err := f.restore(f.ada, id); err != nil {
			t.Fatal(err)
		}
	}
	if got := used(); len(got) != 12 {
		t.Errorf("after restoring, only %q have them", got)
	}
}

func TestArchivingAndRestoring(t *testing.T) {
	f := newFixture(t)
	customer := f.mustCreate(f.customer())
	wantCode(t, f.restore(f.ada, customer.Id), connect.CodeFailedPrecondition, "restored already")
	if err := f.archive(f.ada, customer.Id); err != nil {
		t.Fatal(err)
	}
	// Its page still opens, for everyone who could open it.
	if e := f.get(f.vera, customer.Id); e.ArchivedAt == nil || e.ArchivedBy != "Ada" || e.Entry.Name != "Customer" {
		t.Errorf("got %v", e)
	}
	if used, gone := f.lists(f.ada); len(used) > 0 || !slices.Equal(gone, []string{"Customer"}) {
		t.Errorf("got %q and %q", used, gone)
	}

	// Its name is free, until it's restored.
	other := f.mustCreate(word("Buyer"))
	if _, err := f.update(other, 1, func(in *glintv1.ContextInput) { in.OtherNames = []string{"customer"} }); err != nil {
		t.Fatal(err)
	}
	wantCode(t, f.restore(f.ada, customer.Id), connect.CodeAlreadyExists, "“Buyer” now")
	if f.get(f.ada, customer.Id).ArchivedAt == nil {
		t.Error("it was restored")
	}
	if err := f.archive(f.ada, other.Id); err != nil {
		t.Fatal(err)
	}
	if err := f.restore(f.ada, customer.Id); err != nil {
		t.Fatal(err)
	}
	e := f.get(f.ada, customer.Id)
	if e.ArchivedAt != nil || e.ArchivedBy != "" || len(e.Entry.Segments) != len(customer.Entry.Segments) {
		t.Errorf("got %v", e)
	}
	history := f.versions(f.ada, customer.Id)
	if len(history) != 3 || history[0].Event != restored || history[1].Event != archived || history[1].Reason != "Nobody says it" || history[2].Event != 0 {
		t.Errorf("got %v", history)
	}
	// It can be changed again, from the version it has now.
	if _, err := f.update(e, e.Version, func(in *glintv1.ContextInput) { in.Meaning = "Else" }); err != nil {
		t.Error(err)
	}

	// For good.
	if err := f.archive(f.ada, customer.Id); err != nil {
		t.Fatal(err)
	}
	if err := f.erase(f.ada, customer.Id); err != nil {
		t.Fatal(err)
	}
	var left int
	if err := f.pool.QueryRow(t.Context(), `SELECT count(*) FROM context_versions WHERE entry_id = $1`, customer.Id).Scan(&left); err != nil || left > 0 {
		t.Errorf("%d versions are left, %v", left, err)
	}
}

func TestWhoArchivesAndRestores(t *testing.T) {
	f := newFixture(t)
	acts := map[string]func(context.Context, string) error{"archive": f.archive, "restore": f.restore, "delete": f.erase}
	organizations, bens := f.mustCreate(word("Region")), f.mustSave(f.ben, word("Churn"))
	for name, act := range acts {
		for _, ctx := range []context.Context{f.ben, f.vera} {
			if err := act(ctx, organizations.Id); connect.CodeOf(err) != connect.CodePermissionDenied {
				t.Errorf("%s: got %v", name, err)
			}
		}
		if err := act(f.vera, bens.Id); connect.CodeOf(err) != connect.CodeNotFound {
			t.Errorf("%s: got %v", name, err)
		}
		// Admins can see someone's own, and not change it.
		if err := act(f.ada, bens.Id); connect.CodeOf(err) != connect.CodePermissionDenied {
			t.Errorf("%s: got %v", name, err)
		}
	}

	// What an app forgets is archived, and only he brings it back.
	app := auth.WithApp(f.ben, "Claude")
	if err := f.forget(app, bens.Id); err != nil {
		t.Fatal(err)
	}
	if names, _ := f.find(app, "", "churn"); len(names) > 0 {
		t.Errorf("it's still used: %q", names)
	}
	wantCode(t, f.forget(app, bens.Id), connect.CodeNotFound, "archived")
	if _, gone := f.lists(f.ben); !slices.Equal(gone, []string{"Churn"}) {
		t.Errorf("got %q", gone)
	}
	if _, gone := f.lists(f.ada); len(gone) > 0 {
		t.Errorf("Ada's list has %q", gone)
	}
	if v := f.versions(f.ben, bens.Id)[0]; v.Event != archived || v.App != "Claude" {
		t.Errorf("got %v", v)
	}
	// Not over what the organization has defined since.
	churn := f.mustCreate(word("Churn"))
	wantCode(t, f.restore(f.ben, bens.Id), connect.CodeAlreadyExists, "the organization's “Churn” now")
	if err := f.archive(f.ada, churn.Id); err != nil {
		t.Fatal(err)
	}
	if err := f.restore(f.ben, bens.Id); err != nil {
		t.Fatal(err)
	}
	if names, _ := f.find(app, "", "churn"); !slices.Equal(names, []string{"Churn"}) {
		t.Errorf("got %q", names)
	}
	if err := f.erase(f.ben, bens.Id); err != nil {
		t.Error(err)
	}
}

func TestArchivedEntriesLeaveRoom(t *testing.T) {
	f := newFixture(t)
	mine := f.mustSave(f.ben, word("Churn"))
	if err := f.archive(f.ben, mine.Id); err != nil {
		t.Fatal(err)
	}
	if _, err := f.pool.Exec(t.Context(), `
		INSERT INTO context_entries (type, name, meaning, everywhere, owner_id, status)
		SELECT 'note', 'Note ' || n, 'Some', true, $1, 'confirmed' FROM generate_series(1, 199) n`, auth.CurrentUser(f.ben).ID); err != nil {
		t.Fatal(err)
	}
	f.mustSave(f.ben, word("Region"))
	wantCode(t, f.restore(f.ben, mine.Id), connect.CodeFailedPrecondition, "200")
}
