package contexts_test

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"

	"connectrpc.com/connect"
	"github.com/google/uuid"
	"google.golang.org/protobuf/proto"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/charts"
	"github.com/falsaffa/glint/backend/internal/dashboards"
)

const (
	salesSQL    = "SELECT date_trunc('month', paid_on) AS month, sum(cents) / 100.0 AS sales FROM orders WHERE paid_on >= '2026-01-01' GROUP BY 1"
	salesConfig = `{"version": 1, "type": "series", "x": {"column": "month"}, "series": [{"column": "sales"}]}`
	tableConfig = `{"version": 1, "type": "table"}`
)

// openCharts and openDashboards are the stores that people save them with.
func (f *fixture) openCharts() *charts.Store { return f.Charts.(*charts.Store) }

func (f *fixture) openDashboards() *dashboards.Store { return f.Dashboards.(*dashboards.Store) }

func (f *fixture) myFolder(ctx context.Context) (id string) {
	f.t.Helper()
	if err := f.pool.QueryRow(ctx, `SELECT id::text FROM folders WHERE my_folder AND owner_id = $1`, auth.CurrentUser(ctx).ID).Scan(&id); err != nil {
		f.t.Fatal(err)
	}
	return id
}

// saveChart saves a chart in someone's own folder.
func (f *fixture) saveChart(ctx context.Context, name, connectionID, sql string) charts.Chart {
	f.t.Helper()
	c, err := f.openCharts().Create(ctx, auth.CurrentUser(ctx).ID, f.myFolder(ctx), charts.Input{
		Name: name, Description: "About " + name, ConnectionID: connectionID, SQL: sql, Config: tableConfig,
	})
	if err != nil {
		f.t.Fatal(err)
	}
	return c
}

// saveDashboard saves one in someone's own folder, with a chart on each
// connection, text, and a filter.
func (f *fixture) saveDashboard(ctx context.Context, name string, connectionIDs ...string) dashboards.Dashboard {
	f.t.Helper()
	in := dashboards.Input{
		Name: name, Texts: []dashboards.Text{{Markdown: "What to look for", Place: dashboards.Place{Width: 32, Height: 4}, Padding: "medium"}},
	}
	for i, id := range connectionIDs {
		in.Charts = append(in.Charts, dashboards.Chart{
			ID: uuid.NewString(), Title: fmt.Sprintf("%s %d", name, i+1), ConnectionID: id, SQL: "SELECT * FROM orders", Config: tableConfig,
			Place: dashboards.Place{Row: 4 + int32(i)*8, Width: 16, Height: 8},
		})
	}
	d, err := f.openDashboards().Create(ctx, auth.CurrentUser(ctx).ID, f.myFolder(ctx), in, nil)
	if err != nil {
		f.t.Fatal(err)
	}
	return d
}

func copyChart(id string) *glintv1.ContextAttachment {
	return &glintv1.ContextAttachment{Content: &glintv1.ContextAttachment_CopyChartId{CopyChartId: id}}
}

func copyDashboard(id string) *glintv1.ContextAttachment {
	return &glintv1.ContextAttachment{Content: &glintv1.ContextAttachment_CopyDashboardId{CopyDashboardId: id}}
}

// open opens what's attached to an entry.
func (f *fixture) open(ctx context.Context, entryID, id string) *glintv1.ContextAttachment {
	f.t.Helper()
	res, err := f.GetContextAttachment(ctx, connect.NewRequest(&glintv1.GetContextAttachmentRequest{ContextId: entryID, Id: id}))
	if err != nil {
		f.t.Fatal(err)
	}
	return res.Msg.Attachment
}

func names(list []*glintv1.ContextAttachment) (out []string) {
	for _, a := range list {
		out = append(out, a.Name)
	}
	return out
}

func TestAttachingToEveryType(t *testing.T) {
	f := newFixture(t)
	chart, dashboard := f.saveChart(f.ada, "Orders", f.production, "SELECT * FROM orders"), f.saveDashboard(f.ada, "Overview", f.production, f.warehouse)
	about := word("Cents")
	about.Type = note
	bars := word("Bars")
	bars.Type = preference
	for _, in := range []*glintv1.ContextInput{word("ARR"), f.customer(), f.sales(f.production), about, bars} {
		named := copyChart(chart.ID)
		named.Name, named.Description = "Like this one", "The colors"
		in.Attachments = []*glintv1.ContextAttachment{copyDashboard(dashboard.ID), copyChart(chart.ID), named}
		e := f.get(f.ada, f.mustCreate(in).Id)
		got := e.Entry.Attachments
		if !slices.Equal(names(got), []string{"Overview", "Orders", "Like this one"}) || got[1].Description != "About Orders" || got[2].Description != "The colors" {
			t.Fatalf("%s: got %v", in.Name, got)
		}
		if o := got[0].Outline; o.Kind != glintv1.AttachmentKind_ATTACHMENT_KIND_DASHBOARD || !slices.Equal(o.Charts, []string{"Overview 1", "Overview 2"}) || !slices.Equal(o.ConnectionIds, []string{f.production, f.warehouse}) {
			t.Errorf("%s: got %v", in.Name, o)
		}
		// The entry only lists them, since a few dashboards are large.
		if got[0].Content != nil || got[1].Content != nil {
			t.Errorf("%s: got %v", in.Name, got)
		}
		if c := f.open(f.ada, e.Id, got[1].Id).GetChart(); c.GetQuery() != "SELECT * FROM orders" || c.ConnectionId != f.production || !c.CanQuery {
			t.Errorf("%s: got %v", in.Name, c)
		}
		d := f.open(f.ada, e.Id, got[0].Id).GetDashboard()
		if len(d.GetCharts()) != 2 || len(d.Texts) != 1 || d.Texts[0].Markdown != "What to look for" || d.Charts[1].Place.Row != 12 {
			t.Errorf("%s: got %v", in.Name, d)
		}
	}
	// So can people's own.
	own := word("My ARR")
	own.Attachments = []*glintv1.ContextAttachment{copyChart(f.saveChart(f.ben, "Ben's", f.production, "SELECT 1 AS one").ID)}
	saved := f.mustSave(f.ben, own)
	if got := f.open(f.ben, saved.Id, saved.Entry.Attachments[0].Id); got.Name != "Ben's" {
		t.Errorf("got %v", got)
	}
	// A metric answers with its own chart, whatever is attached to it.
	res, err := f.ListContext(f.ada, connect.NewRequest(&glintv1.ListContextRequest{}))
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range res.Msg.Entries {
		if e.Attachments == 0 {
			t.Errorf("%s has no count", e.Name)
		}
		if e.Name == "Sales" {
			ran := f.run(f.ada, &glintv1.RunMetricRequest{Id: e.Id, ConnectionId: f.production})
			if columns := ran.GetResult().GetColumns(); len(columns) != 2 || columns[1].Name != "sales" {
				t.Errorf("got %v", ran)
			}
		}
	}
}

func TestAnAttachmentIsACopy(t *testing.T) {
	f := newFixture(t)
	chart, dashboard := f.saveChart(f.ada, "Orders", f.production, "SELECT id FROM orders"), f.saveDashboard(f.ada, "Overview", f.production)
	in := word("ARR")
	in.Attachments = []*glintv1.ContextAttachment{copyChart(chart.ID), copyDashboard(dashboard.ID)}
	e := f.mustCreate(in)
	ada := auth.CurrentUser(f.ada).ID

	// Changing or deleting the originals changes nothing in the entry.
	if _, err := f.openCharts().Update(f.ada, ada, chart.ID, chart.Version, charts.Input{Name: "Other", ConnectionID: f.production, SQL: "SELECT 2", Config: tableConfig}); err != nil {
		t.Fatal(err)
	}
	if err := f.openDashboards().Delete(f.ada, ada, dashboard.ID); err != nil {
		t.Fatal(err)
	}
	now := f.get(f.ada, e.Id)
	if !proto.Equal(now.Entry, e.Entry) || now.Version != 1 {
		t.Errorf("got %v, want %v", now, e)
	}
	if got := f.open(f.ada, e.Id, e.Entry.Attachments[0].Id); got.Name != "Orders" || got.GetChart().GetQuery() != "SELECT id FROM orders" {
		t.Errorf("got %v", got)
	}
	board := f.open(f.ada, e.Id, e.Entry.Attachments[1].Id)
	if len(board.GetDashboard().GetCharts()) != 1 {
		t.Errorf("got %v", board)
	}

	// Changing the copies changes nothing in the originals, and is in the entry's history.
	next, err := f.update(now, 1, func(in *glintv1.ContextInput) {
		c := f.open(f.ada, e.Id, e.Entry.Attachments[0].Id)
		c.GetChart().Query = "SELECT cents FROM orders"
		d := proto.Clone(board).(*glintv1.ContextAttachment)
		first := d.GetDashboard().Charts[0]
		first.Title = "Renamed"
		d.GetDashboard().Charts = append(d.GetDashboard().Charts, &glintv1.DashboardChart{
			Title: "New", ConnectionId: f.production, Query: "SELECT 1 AS one", Config: tableConfig, Place: &glintv1.GridPlace{Row: 40, Width: 8, Height: 8},
		})
		in.Attachments = []*glintv1.ContextAttachment{c, d}
	})
	if err != nil {
		t.Fatal(err)
	}
	if c := f.open(f.ada, e.Id, e.Entry.Attachments[0].Id); c.GetChart().GetQuery() != "SELECT cents FROM orders" {
		t.Errorf("got %v", c)
	}
	if o := next.Entry.Attachments[1].Outline; !slices.Equal(o.Charts, []string{"Renamed", "New"}) || o.Fingerprint == board.Outline.Fingerprint {
		t.Errorf("got %v", o)
	}
	if c, err := f.openCharts().Get(f.ada, ada, chart.ID); err != nil || c.SQL != "SELECT 2" {
		t.Errorf("got %v, %v", c, err)
	}
	res, err := f.ListContextVersions(f.ada, connect.NewRequest(&glintv1.ListContextVersionsRequest{Id: e.Id}))
	if err != nil || len(res.Msg.Versions) != 2 {
		t.Fatalf("got %v, %v", res, err)
	}
	latest, first := res.Msg.Versions[0].Entry.Attachments, res.Msg.Versions[1].Entry.Attachments
	if latest[0].Id != first[0].Id || latest[0].Outline.Fingerprint == first[0].Outline.Fingerprint || !slices.Equal(first[1].Outline.Charts, []string{"Overview 1"}) {
		t.Errorf("got %v and %v", latest, first)
	}
}

func TestAnUnchangedAttachmentIsKept(t *testing.T) {
	f := newFixture(t)
	in := word("ARR")
	in.Attachments = []*glintv1.ContextAttachment{
		copyChart(f.saveChart(f.ada, "Orders", f.production, "SELECT id FROM orders").ID), copyDashboard(f.saveDashboard(f.ada, "Overview", f.production).ID),
	}
	e := f.mustCreate(in)
	first, second := e.Entry.Attachments[0], e.Entry.Attachments[1]

	// With only its id, it stays as it is, and so does what it holds.
	next, err := f.update(e, 1, func(in *glintv1.ContextInput) {
		in.Attachments = []*glintv1.ContextAttachment{{Id: second.Id}, {Id: first.Id, Name: "The first orders"}}
	})
	if err != nil {
		t.Fatal(err)
	}
	if got := next.Entry.Attachments; !proto.Equal(got[0], second) || got[1].Name != "The first orders" || got[1].Description != "" || got[1].Outline.Fingerprint != first.Outline.Fingerprint {
		t.Errorf("got %v", got)
	}
	// Sending the same back in full doesn't count as a change.
	same, err := f.update(next, 2, func(in *glintv1.ContextInput) {
		in.Attachments[0], in.Attachments[1] = f.open(f.ada, e.Id, second.Id), f.open(f.ada, e.Id, first.Id)
	})
	if err != nil || !proto.Equal(same.Entry, next.Entry) {
		t.Errorf("got %v, %v, want %v", same, err, next)
	}
	// One that's left out is removed.
	none, err := f.update(same, same.Version, func(in *glintv1.ContextInput) { in.Attachments = nil })
	if err != nil || len(none.Entry.Attachments) != 0 {
		t.Errorf("got %v, %v", none, err)
	}
	_, err = f.GetContextAttachment(f.ada, connect.NewRequest(&glintv1.GetContextAttachmentRequest{ContextId: e.Id, Id: first.Id}))
	wantCode(t, err, connect.CodeNotFound, "isn't attached any more")
}

func TestWhatCantBeAttached(t *testing.T) {
	f := newFixture(t)
	chart := f.saveChart(f.ada, "Orders", f.production, "SELECT id FROM orders")
	benChart := f.saveChart(f.ben, "Ben's", f.warehouse, "SELECT id FROM orders")
	benBoard := f.saveDashboard(f.ben, "Both", f.production, f.warehouse)
	for name, tt := range map[string]struct {
		by   context.Context
		a    *glintv1.ContextAttachment
		code connect.Code
		says string
	}{
		"nothing":                    {f.ben, &glintv1.ContextAttachment{Name: "Empty"}, connect.CodeInvalidArgument, "Say what to attach"},
		"another's private chart":    {f.ben, copyChart(chart.ID), connect.CodeNotFound, "can't open it"},
		"no such dashboard":          {f.ben, copyDashboard(uuid.NewString()), connect.CodeNotFound, "can't open it"},
		"not an id":                  {f.ben, copyDashboard("overview"), connect.CodeNotFound, "can't open it"},
		"no Can query":               {f.ben, copyChart(benChart.ID), connect.CodePermissionDenied, "“Ben's”"},
		"no Can query for one of it": {f.ben, copyDashboard(benBoard.ID), connect.CodePermissionDenied, "“Both 2”"},
		"another entry's":            {f.ben, &glintv1.ContextAttachment{Id: uuid.NewString()}, connect.CodeFailedPrecondition, "isn't on this entry"},
		"a config that's wrong": {f.ben, &glintv1.ContextAttachment{Name: "Wrong", Content: &glintv1.ContextAttachment_Chart{Chart: &glintv1.AttachedChart{
			ConnectionId: f.production, Query: "SELECT 1", Config: "nope",
		}}}, connect.CodeInvalidArgument, ""},
		"no name": {f.ben, &glintv1.ContextAttachment{Content: &glintv1.ContextAttachment_Chart{Chart: &glintv1.AttachedChart{
			ConnectionId: f.production, Query: "SELECT 1", Config: tableConfig,
		}}}, connect.CodeInvalidArgument, "Name each attachment"},
		"a new chart without Can query": {f.ben, &glintv1.ContextAttachment{Name: "New", Content: &glintv1.ContextAttachment_Chart{Chart: &glintv1.AttachedChart{
			ConnectionId: f.warehouse, Query: "SELECT 1", Config: tableConfig,
		}}}, connect.CodePermissionDenied, "“New”"},
	} {
		in := word("ARR")
		in.Attachments = []*glintv1.ContextAttachment{tt.a}
		_, err := f.save(tt.by, &glintv1.SaveContextRequest{Input: in})
		if connect.CodeOf(err) != tt.code || err == nil || !strings.Contains(err.Error(), tt.says) {
			t.Errorf("%s: got %v, want %s that says %q", name, err, tt.code, tt.says)
		}
	}
	in := word("Many")
	for range 51 {
		in.Attachments = append(in.Attachments, copyChart(chart.ID))
	}
	_, err := f.create(in)
	wantCode(t, err, connect.CodeInvalidArgument, "at most 50")

	large := f.saveChart(f.ada, "Large", f.production, "SELECT 1 -- "+strings.Repeat("x", 99_000))
	in.Attachments = nil
	for range 45 {
		in.Attachments = append(in.Attachments, copyChart(large.ID))
	}
	_, err = f.create(in)
	wantCode(t, err, connect.CodeInvalidArgument, "at most 4 MB")
}

func TestAttachedSQLIsForThoseWhoCanQuery(t *testing.T) {
	f := newFixture(t)
	in := word("ARR")
	in.Attachments = []*glintv1.ContextAttachment{
		copyChart(f.saveChart(f.ada, "Warehouse orders", f.warehouse, "SELECT id FROM orders").ID), copyDashboard(f.saveDashboard(f.ada, "Overview", f.production, f.warehouse).ID),
	}
	e := f.mustCreate(in)
	chart, board := e.Entry.Attachments[0].Id, e.Entry.Attachments[1].Id
	if got := f.open(f.ben, e.Id, chart); got.Name != "Warehouse orders" || got.GetChart().GetQuery() != "" || got.GetChart().GetConfig() != "" || got.GetChart().GetCanQuery() {
		t.Errorf("Ben got %v", got)
	}
	d := f.open(f.ben, e.Id, board).GetDashboard()
	if d.Charts[0].Query == "" || !d.Charts[0].CanQuery || d.Charts[1].Query != "" || d.Charts[1].Config != "" || d.Charts[1].Title != "Overview 2" {
		t.Errorf("Ben got %v", d)
	}
	for _, c := range f.open(f.vera, e.Id, board).GetDashboard().Charts {
		if c.Query != "" || c.Config != "" || c.Title == "" {
			t.Errorf("Vera got %v", c)
		}
	}

	// Ben changes the rest of the dashboard. The chart that he can't see stays.
	id := f.mustSuggest(f.ben, changed(f.get(f.ben, e.Id), func(in *glintv1.ContextInput) {
		d.Charts[0].Query, d.Charts[1].Place.Column = "SELECT cents FROM orders", 16
		in.Attachments[1] = &glintv1.ContextAttachment{Id: board, Name: "Overview", Content: &glintv1.ContextAttachment_Dashboard{Dashboard: d}}
	}))
	// The review opens what would be attached. Nothing has changed yet.
	res, err := f.GetContextAttachment(f.ada, connect.NewRequest(&glintv1.GetContextAttachmentRequest{SuggestionId: id, Id: board}))
	if err != nil || res.Msg.Attachment.GetDashboard().Charts[0].Query != "SELECT cents FROM orders" {
		t.Errorf("got %v, %v", res, err)
	}
	if now := f.open(f.ada, e.Id, board).GetDashboard(); now.Charts[0].Query != "SELECT * FROM orders" {
		t.Errorf("it changed already: %v", now)
	}
	if _, err := f.approve(id, 1, nil); err != nil {
		t.Fatal(err)
	}
	now := f.open(f.ada, e.Id, board).GetDashboard()
	if now.Charts[0].Query != "SELECT cents FROM orders" || now.Charts[1].Query != "SELECT * FROM orders" || now.Charts[1].ConnectionId != f.warehouse || now.Charts[1].Place.Column != 16 {
		t.Errorf("got %v", now)
	}

	// He can't move a chart he can't see to a database that he can.
	d.Charts[1].ConnectionId, d.Charts[1].Query, d.Charts[1].Config = f.production, "SELECT 1", tableConfig
	d.Charts[0].Title = "Orders"
	id = f.mustSuggest(f.ben, changed(f.get(f.ben, e.Id), func(in *glintv1.ContextInput) {
		in.Attachments[1] = &glintv1.ContextAttachment{Id: board, Name: "Overview", Content: &glintv1.ContextAttachment_Dashboard{Dashboard: d}}
	}))
	if _, err := f.approve(id, 2, nil); err != nil {
		t.Fatal(err)
	}
	if now := f.open(f.ada, e.Id, board).GetDashboard(); now.Charts[1].ConnectionId != f.warehouse || now.Charts[1].Query != "SELECT * FROM orders" || now.Charts[0].Title != "Orders" {
		t.Errorf("got %v", now)
	}
}

func TestSuggestingAnAttachment(t *testing.T) {
	f := newFixture(t)
	e := f.mustCreate(word("ARR"))
	chart := f.saveChart(f.ben, "Ben's", f.production, "SELECT id FROM orders")
	id := f.mustSuggest(f.ben, changed(e, func(in *glintv1.ContextInput) { in.Attachments = append(in.Attachments, copyChart(chart.ID)) }))
	// It's what Ben suggested, even once his chart is gone.
	if err := f.openCharts().Delete(f.ben, auth.CurrentUser(f.ben).ID, chart.ID); err != nil {
		t.Fatal(err)
	}
	got := f.suggestion(f.ada, id)
	if len(got.Input.GetAttachments()) != 1 || len(got.Entry.Entry.Attachments) != 0 {
		t.Fatalf("got %v", got)
	}
	attached := got.Input.Attachments[0]
	_, err := f.GetContextAttachment(f.vera, connect.NewRequest(&glintv1.GetContextAttachmentRequest{SuggestionId: id, Id: attached.Id}))
	wantCode(t, err, connect.CodeNotFound, "")
	// An admin renames it while approving.
	in := proto.Clone(got.Input).(*glintv1.ContextInput)
	in.Attachments[0].Name = "Orders"
	if _, err := f.approve(id, 1, in); err != nil {
		t.Fatal(err)
	}
	if now := f.get(f.ada, e.Id); !slices.Equal(names(now.Entry.Attachments), []string{"Orders"}) {
		t.Errorf("got %v", now)
	}
	if got := f.open(f.ada, e.Id, attached.Id); got.GetChart().GetQuery() != "SELECT id FROM orders" {
		t.Errorf("got %v", got)
	}
	// Suggesting what's there already changes nothing.
	_, err = f.suggest(f.ben, changed(f.get(f.ben, e.Id), func(in *glintv1.ContextInput) { in.Attachments = []*glintv1.ContextAttachment{{Id: attached.Id}} }))
	wantCode(t, err, connect.CodeInvalidArgument, "says already")
}

func TestAttachmentsStayWithAnEntry(t *testing.T) {
	f := newFixture(t)
	own := word("Churn")
	own.Attachments = []*glintv1.ContextAttachment{copyDashboard(f.saveDashboard(f.ada, "Overview", f.production).ID)}
	saved, err := f.save(f.ada, &glintv1.SaveContextRequest{Input: own, Confirmed: true})
	if err != nil {
		t.Fatal(err)
	}
	// Sharing it, archiving it, and restoring it all keep them.
	res, err := f.CreateContext(f.ada, connect.NewRequest(&glintv1.CreateContextRequest{Input: saved.Entry, FromId: saved.Id}))
	if err != nil {
		t.Fatal(err)
	}
	shared := res.Msg.Entry
	if err := f.archive(f.ada, shared.Id); err != nil {
		t.Fatal(err)
	}
	if err := f.restore(f.ada, shared.Id); err != nil {
		t.Fatal(err)
	}
	if got := f.open(f.ben, shared.Id, shared.Entry.Attachments[0].Id); len(got.GetDashboard().GetCharts()) != 1 {
		t.Errorf("got %v", got)
	}
	if err := f.archive(f.ada, shared.Id); err != nil {
		t.Fatal(err)
	}
	// AI apps don't get what's archived.
	_, err = f.GetContextAttachment(auth.WithApp(f.ada, "Claude"), connect.NewRequest(&glintv1.GetContextAttachmentRequest{ContextId: shared.Id, Id: shared.Entry.Attachments[0].Id}))
	if err == nil {
		t.Error("an app got what's attached to an archived entry")
	}
}

func TestAttachmentsWhoseConnectionIsDeleted(t *testing.T) {
	f := newFixture(t)
	in := word("ARR")
	in.Attachments = []*glintv1.ContextAttachment{copyDashboard(f.saveDashboard(f.ada, "Overview", f.production, f.warehouse).ID)}
	e := f.mustCreate(in)
	if n, err := f.openCharts().Count(f.ada, f.warehouse); err != nil || n != 2 {
		t.Errorf("%d charts use it, %v. Want the dashboard's and the entry's", n, err)
	}
	if err := f.Connections.Store.Delete(f.ada, f.warehouse); err != nil {
		t.Fatal(err)
	}
	now := f.get(f.ada, e.Id)
	if len(now.NeedsAttention) != 1 || !strings.Contains(now.NeedsAttention[0], "“Overview”") {
		t.Errorf("got %v", now.NeedsAttention)
	}
	board := f.open(f.ada, e.Id, now.Entry.Attachments[0].Id)
	gone := board.GetDashboard().Charts[1]
	if gone.ConnectionId != "" || gone.Query == "" || gone.CanQuery {
		t.Errorf("got %v", gone)
	}
	// The rest can still be changed, and choosing another database fixes it.
	board.GetDashboard().Charts[0].Title = "Orders"
	next, err := f.update(now, 1, func(in *glintv1.ContextInput) { in.Attachments[0] = board })
	if err != nil || len(next.NeedsAttention) != 1 {
		t.Fatalf("got %v, %v", next, err)
	}
	gone.ConnectionId = f.production
	next, err = f.update(next, 2, func(in *glintv1.ContextInput) { in.Attachments[0] = board })
	if err != nil || len(next.NeedsAttention) != 0 {
		t.Errorf("got %v, %v", next, err)
	}
}

func TestAttachedChartsWithAnOldCondition(t *testing.T) {
	f := newFixture(t)
	customer := f.mustCreate(f.customer())
	const has = "SELECT count(*) FROM companies WHERE status = 'active' AND trial_ends_at < now()"
	in := word("Growth")
	in.Attachments = []*glintv1.ContextAttachment{copyChart(f.saveChart(f.ada, "Customers", f.production, has).ID)}
	f.mustCreate(in)
	id := f.mustSuggest(f.ben, changed(customer, func(in *glintv1.ContextInput) { in.Segments[0].Condition = "status = 'active'" }))
	res, err := f.ListAffectedCharts(f.ada, connect.NewRequest(&glintv1.ListAffectedChartsRequest{Id: id}))
	if err != nil {
		t.Fatal(err)
	}
	var attached []*glintv1.AffectedChart
	for _, c := range res.Msg.Charts {
		if c.AttachedTo != "" {
			attached = append(attached, c)
		}
	}
	if len(res.Msg.Charts) != 2 || len(attached) != 1 || attached[0].Name != "Customers" || attached[0].AttachedTo != "Growth" {
		t.Errorf("got %v", res.Msg)
	}
}

func TestAttachedFiltersAreChecked(t *testing.T) {
	f := newFixture(t)
	found, err := f.Connections.FindFilters(f.ada, connect.NewRequest(&glintv1.FindFiltersRequest{ConnectionId: f.production, Query: salesSQL}))
	if err != nil || len(found.Msg.Targets) == 0 {
		t.Fatalf("got %v, %v", found, err)
	}
	with := func(target string) *glintv1.ContextInput {
		in := word("ARR")
		in.Attachments = []*glintv1.ContextAttachment{{Name: "Sales", Content: &glintv1.ContextAttachment_Chart{Chart: &glintv1.AttachedChart{
			ConnectionId: f.production, Query: salesSQL, Config: salesConfig, Filters: []*glintv1.ChartFilter{{Id: uuid.NewString(), Name: "Paid", Targets: []string{target}}},
		}}}}
		return in
	}
	_, err = f.create(with("nothing like it"))
	wantCode(t, err, connect.CodeFailedPrecondition, "isn't in the SQL any more")
	e := f.mustCreate(with(found.Msg.Targets[0].Target))
	if c := f.open(f.ada, e.Id, e.Entry.Attachments[0].Id).GetChart(); len(c.GetFilters()) != 1 || c.Filters[0].Name != "Paid" {
		t.Errorf("got %v", c)
	}
}
