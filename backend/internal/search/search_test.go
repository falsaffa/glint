package search

import (
	"context"
	"fmt"
	"os"
	"slices"
	"testing"
	"time"

	"connectrpc.com/connect"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/database"
	"github.com/falsaffa/glint/backend/internal/testdb"
	"github.com/falsaffa/glint/backend/migrations"
)

const (
	chartKind     = glintv1.SearchKind_SEARCH_KIND_CHART
	dashboardKind = glintv1.SearchKind_SEARCH_KIND_DASHBOARD
	folderKind    = glintv1.SearchKind_SEARCH_KIND_FOLDER
	documentKind  = glintv1.SearchKind_SEARCH_KIND_DOCUMENT
	contextKind   = glintv1.SearchKind_SEARCH_KIND_CONTEXT
)

type fixture struct {
	t        testing.TB
	pool     *pgxpool.Pool
	service  *Service
	ada, ben context.Context
	// Ada's own organization folder, which Ben can't see.
	finance string
}

func id(ctx context.Context) string { return auth.CurrentUser(ctx).ID }

func newFixture(t *testing.T) *fixture {
	t.Helper()
	pool, err := database.Open(t.Context(), testdb.New(t), "")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if _, err := database.Migrate(t.Context(), pool, migrations.FS); err != nil {
		t.Fatal(err)
	}
	f := &fixture{t: t, pool: pool, service: &Service{Store: NewStore(pool)}}
	user := func(name string) context.Context {
		id, err := auth.NewStore(pool).AddUser(t.Context(), auth.Identity{Issuer: "test", Subject: name, Email: name + "@example.com", Name: name}, auth.RoleEditor)
		if err != nil {
			t.Fatal(err)
		}
		return auth.WithUser(t.Context(), auth.User{ID: id, Name: name, Role: auth.RoleEditor})
	}
	f.ada, f.ben = user("Ada"), user("Ben")
	f.finance = f.folder("", "Finance", f.ada)
	f.grant(f.finance, f.ada)
	return f
}

func (f *fixture) insert(sql string, args ...any) string {
	f.t.Helper()
	var id string
	if err := f.pool.QueryRow(f.t.Context(), sql, args...).Scan(&id); err != nil {
		f.t.Fatal(err)
	}
	return id
}

func (f *fixture) exec(sql string, args ...any) {
	f.t.Helper()
	if _, err := f.pool.Exec(f.t.Context(), sql, args...); err != nil {
		f.t.Fatal(err)
	}
}

func (f *fixture) grant(folder string, who context.Context) {
	f.t.Helper()
	f.exec(`INSERT INTO folder_grants (folder_id, user_id, level) VALUES ($1, $2, 1)`, folder, id(who))
}

func (f *fixture) revoke(folder string, who context.Context) {
	f.t.Helper()
	f.exec(`DELETE FROM folder_grants WHERE folder_id = $1 AND user_id = $2`, folder, id(who))
}

func (f *fixture) folder(parent, name string, by context.Context) string {
	f.t.Helper()
	return f.insert(`INSERT INTO folders (parent_id, name, created_by) VALUES (nullif($1, '')::uuid, $2, $3) RETURNING id::text`, parent, name, id(by))
}

func (f *fixture) chart(folder, name, description string, by context.Context) string {
	f.t.Helper()
	return f.insert(`INSERT INTO charts (folder_id, name, description, sql, config, created_by)
		VALUES ($1, $2, $3, 'SELECT secret', '{"type": "pie"}', $4) RETURNING id::text`, folder, name, description, id(by))
}

func (f *fixture) dashboard(folder, name string, by context.Context, charts ...string) string {
	f.t.Helper()
	d := f.insert(`INSERT INTO dashboards (folder_id, name, created_by) VALUES ($1, $2, $3) RETURNING id::text`, folder, name, id(by))
	for i, title := range charts {
		f.exec(`INSERT INTO dashboard_charts (id, dashboard_id, position, title, sql, config, grid_column, grid_row, width, height)
			VALUES (gen_random_uuid(), $1, $2, $3, '', '{}', 0, 0, 8, 6)`, d, i, title)
	}
	return d
}

func (f *fixture) document(folder, name string, by context.Context, texts ...string) string {
	f.t.Helper()
	d := f.insert(`INSERT INTO documents (folder_id, name, created_by) VALUES ($1, $2, $3) RETURNING id::text`, folder, name, id(by))
	for i, markdown := range texts {
		f.exec(`INSERT INTO document_blocks (id, document_id, position, kind, markdown) VALUES (gen_random_uuid(), $1, $2, 'text', $3)`, d, i, markdown)
	}
	return d
}

func (f *fixture) context(name, meaning string, by context.Context, otherNames ...string) string {
	f.t.Helper()
	return f.insert(`INSERT INTO context_entries (type, name, other_names, meaning, everywhere, created_by)
		VALUES ('glossary', $1, $2, $3, true, $4) RETURNING id::text`, name, otherNames, meaning, id(by))
}

func (f *fixture) search(ctx context.Context, req *glintv1.SearchRequest) *glintv1.SearchResponse {
	f.t.Helper()
	res, err := f.service.Search(ctx, connect.NewRequest(req))
	if err != nil {
		f.t.Fatal(err)
	}
	return res.Msg
}

func names(results []*glintv1.SearchResult) []string {
	var out []string
	for _, r := range results {
		out = append(out, r.Name)
	}
	return out
}

func (f *fixture) want(ctx context.Context, req *glintv1.SearchRequest, want ...string) []*glintv1.SearchResult {
	f.t.Helper()
	res := f.search(ctx, req)
	if got := names(res.Results); !slices.Equal(got, want) || int(res.Total) != len(want) {
		f.t.Fatalf("%v: got %q of %d, want %q", req, got, res.Total, want)
	}
	return res.Results
}

// Everything people can make has to be searchable. A new table fails here
// until it's in sources, or in notSearched with a reason.
func TestEveryTableIsAccountedFor(t *testing.T) {
	f := newFixture(t)
	rows, err := f.pool.Query(t.Context(), `
		SELECT table_name::text FROM information_schema.tables
		WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name <> 'goose_db_version'`)
	if err != nil {
		t.Fatal(err)
	}
	tables, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	known := map[string]bool{}
	for _, s := range sources {
		for _, table := range s.tables {
			known[table] = true
		}
	}
	for table, reason := range notSearched {
		if known[table] || reason == "" {
			t.Errorf("%s: either search it, or say why not", table)
		}
		known[table] = true
	}
	for _, table := range tables {
		if !known[table] {
			t.Errorf("%s: can people make and open these? Then add them to sources in kinds.go, with a SearchKind. If not, add the table to notSearched, with a reason. See docs/specs/013-search.md.", table)
		}
	}
	for table := range known {
		if !slices.Contains(tables, table) {
			t.Errorf("%s is in kinds.go, but there's no such table", table)
		}
	}
}

// Every kind in the API is found, by name and with a typo, and only by those
// who can see it, which for context is everyone. A new kind fails here until it can be made and found.
func TestEveryKindIsFound(t *testing.T) {
	f := newFixture(t)
	make := map[glintv1.SearchKind]func(name string) string{
		chartKind:     func(name string) string { return f.chart(f.finance, name, "", f.ada) },
		dashboardKind: func(name string) string { return f.dashboard(f.finance, name, f.ada) },
		folderKind:    func(name string) string { return f.folder(f.finance, name, f.ada) },
		documentKind:  func(name string) string { return f.document(f.finance, name, f.ada) },
		contextKind:   func(name string) string { return f.context(name, "What Finance calls it.", f.ada, "Wallaby") },
	}
	seen := int32(0)
	for number, name := range glintv1.SearchKind_name {
		kind := glintv1.SearchKind(number)
		if kind == glintv1.SearchKind_SEARCH_KIND_UNSPECIFIED {
			continue
		}
		create := make[kind]
		if create == nil {
			t.Errorf("%s: say how to make one here", name)
			continue
		}
		made := create("Kangaroo")
		for _, query := range []string{"kangaroo", "Kang", "kangraoo", "finance kangaroo"} {
			res := f.search(f.ada, &glintv1.SearchRequest{Query: query, Kinds: []glintv1.SearchKind{kind}})
			if len(res.Results) != 1 || res.Results[0].Id != made || res.Results[0].Kind != kind {
				t.Errorf("%s: %q found %v", name, query, res.Results)
			}
		}
		if kind == contextKind {
			seen++
		}
		if res := f.search(f.ben, &glintv1.SearchRequest{Query: "kangaroo"}); res.Total != seen {
			t.Errorf("%s: Ben found what he can't see: %v", name, res)
		}
	}
	if len(f.search(f.ada, &glintv1.SearchRequest{Query: "kangaroo"}).Results) != len(glintv1.SearchKind_name)-1 {
		t.Error("searching every kind missed some")
	}
}

// Everyone finds context by its words. Its SQL isn't searched, since it's only
// for those who can query the connection.
func TestContextIsFoundByItsWords(t *testing.T) {
	f := newFixture(t)
	made := f.context("Customer", "A company that pays us now.", f.ada, "Client")
	connection := f.insert(`INSERT INTO connections (id, name, kind, host, port, database_name, username, ssl_mode, secret_encrypted)
		VALUES (gen_random_uuid(), 'Shop', 'postgres', 'h', 1, 'd', 'u', 'disable', '') RETURNING id::text`)
	f.exec(`INSERT INTO context_segments (entry_id, position, connection_id, schema_name, table_name, condition)
		VALUES ($1, 0, $2, 'public', 'companies', 'secret_column')`, made, connection)
	for _, query := range []string{"customer", "client", "pays us"} {
		if r := f.want(f.ben, &glintv1.SearchRequest{Query: query}, "Customer")[0]; r.Id != made || r.Kind != contextKind || len(r.FolderPath) != 0 {
			t.Errorf("%q: got %v", query, r)
		}
	}
	f.want(f.ada, &glintv1.SearchRequest{Query: "secret_column"})
	f.want(f.ada, &glintv1.SearchRequest{Query: "companies"})
}

func TestAnOwnEntryIsFoundOnlyByItsOwner(t *testing.T) {
	f := newFixture(t)
	f.context("Customer", "A company that pays us now.", f.ada, "Client")
	f.exec(`INSERT INTO context_entries (type, name, meaning, everywhere, created_by, owner_id, status)
		VALUES ('glossary', 'Customer of mine', 'Whoever I sold to.', true, $1, $1, 'confirmed')`, id(f.ben))
	f.want(f.ben, &glintv1.SearchRequest{Query: "customer"}, "Customer", "Customer of mine")
	f.want(f.ada, &glintv1.SearchRequest{Query: "customer"}, "Customer")
	f.want(f.ada, &glintv1.SearchRequest{Query: "whoever I sold"})
}

func TestResults(t *testing.T) {
	f := newFixture(t)
	reports := f.folder(f.finance, "Reports", f.ada)
	f.chart(reports, "Takings", "Money in, by city", f.ada)
	f.dashboard(reports, "Overview", f.ada, "Refunds", "Orders by city", "Orders")

	r := f.want(f.ada, &glintv1.SearchRequest{Query: "takings"}, "Takings")[0]
	if r.ChartType != "pie" || !slices.Equal(r.FolderPath, []string{"Finance", "Reports"}) || r.CreatedBy != "Ada" || r.UpdatedAt == nil || !slices.Equal(r.MatchedText, []string{"Takings"}) {
		t.Errorf("got %v", r)
	}
	r = f.want(f.ada, &glintv1.SearchRequest{Query: "money"}, "Takings")[0]
	if r.DescriptionMatch != "Money in, by city" {
		t.Errorf("got %v", r)
	}
	r = f.want(f.ada, &glintv1.SearchRequest{Query: "ordres"}, "Overview")[0]
	if r.ChartMatch != "Orders by city" || r.MoreChartMatches != 1 || !slices.Equal(r.MatchedText, []string{"Orders"}) {
		t.Errorf("got %v", r)
	}
	// SQL isn't searched, and nor is punctuation, which isn't a wildcard either.
	f.want(f.ada, &glintv1.SearchRequest{Query: "secret"})
	f.want(f.ada, &glintv1.SearchRequest{Query: "%"})
	f.want(f.ada, &glintv1.SearchRequest{Query: "finance"}, "Finance")
}

func TestFilters(t *testing.T) {
	f := newFixture(t)
	f.grant(f.finance, f.ben)
	f.chart(f.finance, "Revenue one", "", f.ada)
	f.chart(f.finance, "Revenue two", "", f.ben)
	f.dashboard(f.finance, "Revenue three", f.ben)
	// Kept apart, since these were made at almost the same time.
	for i, name := range []string{"one", "two"} {
		f.exec(`UPDATE charts SET updated_at = now() + $1 WHERE name = 'Revenue ' || $2`, time.Duration(i+1)*time.Hour, name)
	}
	charts := []glintv1.SearchKind{chartKind}

	f.want(f.ada, &glintv1.SearchRequest{Query: "revenue"}, "Revenue two", "Revenue one", "Revenue three")
	f.want(f.ada, &glintv1.SearchRequest{Query: "revenue", Kinds: charts}, "Revenue two", "Revenue one")
	f.want(f.ada, &glintv1.SearchRequest{Query: "revenue", Kinds: []glintv1.SearchKind{chartKind, dashboardKind}}, "Revenue two", "Revenue one", "Revenue three")
	f.want(f.ada, &glintv1.SearchRequest{Query: "revenue", CreatedById: id(f.ben)}, "Revenue two", "Revenue three")
	f.want(f.ada, &glintv1.SearchRequest{Query: "revenue", CreatedById: id(f.ben), Kinds: charts}, "Revenue two")
	// Without a query, what changed last comes first. Ben's My Folder isn't Ada's to see.
	f.want(f.ada, &glintv1.SearchRequest{CreatedById: id(f.ben)}, "Revenue two", "Revenue three")
	f.want(f.ada, &glintv1.SearchRequest{Query: "  ", Kinds: charts}, "Revenue two", "Revenue one")

	for _, req := range []*glintv1.SearchRequest{
		{CreatedById: "nope"}, {Kinds: []glintv1.SearchKind{0}}, {Kinds: []glintv1.SearchKind{99}}, {Query: string(slices.Repeat([]rune{'é'}, 201))},
	} {
		if _, err := f.service.Search(f.ada, connect.NewRequest(req)); connect.CodeOf(err) != connect.CodeInvalidArgument {
			t.Errorf("%v: %v", req, err)
		}
	}
}

func (f *fixture) tag(document string, tags ...string) {
	f.t.Helper()
	f.exec(`UPDATE documents SET tags = $2 WHERE id = $1`, document, tags)
}

func (f *fixture) tags(ctx context.Context) []string {
	f.t.Helper()
	res, err := f.service.ListTags(ctx, connect.NewRequest(&glintv1.ListTagsRequest{}))
	if err != nil {
		f.t.Fatal(err)
	}
	var out []string
	for _, t := range res.Msg.Tags {
		out = append(out, fmt.Sprintf("%s %d", t.Name, t.Documents))
	}
	return out
}

func TestTags(t *testing.T) {
	f := newFixture(t)
	shared := f.folder("", "Shared", f.ada)
	f.grant(shared, f.ada)
	f.grant(shared, f.ben)
	f.tag(f.document(shared, "Refunds in March", f.ada), "Refunds", "Finance")
	f.tag(f.document(shared, "Why customers leave", f.ben), "churn", "refunds")
	f.tag(f.document(shared, "Spring refunds", f.ben), "refunds")
	// Ben can't see this one, nor learn what it's about from its tags.
	f.tag(f.document(f.finance, "Layoffs", f.ada), "Layoffs", "refunds")
	f.chart(shared, "Churn by month", "", f.ada)
	f.dashboard(shared, "Finance overview", f.ada)
	// Kept apart, since these were made at almost the same time.
	for i, name := range []string{"Refunds in March", "Why customers leave", "Spring refunds"} {
		f.exec(`UPDATE documents SET updated_at = now() + $1 WHERE name = $2`, time.Duration(i+1)*time.Hour, name)
	}

	// The way most write it, the most used first.
	if got, want := f.tags(f.ada), []string{"refunds 4", "churn 1", "Finance 1", "Layoffs 1"}; !slices.Equal(got, want) {
		t.Errorf("Ada's tags: got %q, want %q", got, want)
	}
	if got, want := f.tags(f.ben), []string{"refunds 3", "churn 1", "Finance 1"}; !slices.Equal(got, want) {
		t.Errorf("Ben's tags: got %q, want %q", got, want)
	}

	// Only documents with every tag, whatever their case.
	f.want(f.ben, &glintv1.SearchRequest{Tags: []string{"REFUNDS"}}, "Spring refunds", "Why customers leave", "Refunds in March")
	f.want(f.ben, &glintv1.SearchRequest{Tags: []string{"refunds", "Churn"}}, "Why customers leave")
	f.want(f.ben, &glintv1.SearchRequest{Tags: []string{"layoffs"}})
	f.want(f.ben, &glintv1.SearchRequest{Query: "spring", Tags: []string{"refunds"}}, "Spring refunds")
	f.want(f.ben, &glintv1.SearchRequest{Tags: []string{"churn"}, Kinds: []glintv1.SearchKind{chartKind}})
	f.want(f.ben, &glintv1.SearchRequest{Tags: []string{"churn"}, Kinds: []glintv1.SearchKind{chartKind, documentKind}}, "Why customers leave")

	// A tag matches as a description does: after the name, and it says which.
	results := f.want(f.ben, &glintv1.SearchRequest{Query: "churn"}, "Churn by month", "Why customers leave")
	if got := results[1]; got.TagMatch != "churn" || got.DescriptionMatch != "" || !slices.Equal(got.MatchedText, []string{"churn"}) {
		t.Errorf("a tag's match: %v", got)
	}
	if got := results[0]; got.TagMatch != "" {
		t.Errorf("a match in the name says no tag: %v", got)
	}
	results = f.want(f.ben, &glintv1.SearchRequest{Query: "finance"}, "Finance overview", "Refunds in March")
	if got := results[1].TagMatch; got != "Finance" {
		t.Errorf("a tag matched as it's written: %q", got)
	}

	for _, req := range []*glintv1.SearchRequest{
		{Tags: slices.Repeat([]string{"a"}, 21)}, {Tags: []string{string(slices.Repeat([]rune{'é'}, 41))}},
	} {
		if _, err := f.service.Search(f.ada, connect.NewRequest(req)); connect.CodeOf(err) != connect.CodeInvalidArgument {
			t.Errorf("%v: %v", req, err)
		}
	}
}

func (f *fixture) creators(ctx context.Context) []string {
	f.t.Helper()
	res, err := f.service.ListCreators(ctx, connect.NewRequest(&glintv1.ListCreatorsRequest{}))
	if err != nil {
		f.t.Fatal(err)
	}
	var out []string
	for _, c := range res.Msg.Creators {
		out = append(out, c.Name)
	}
	return out
}

func TestSearchFollowsAccess(t *testing.T) {
	f := newFixture(t)
	payroll := f.folder(f.finance, "Payroll", f.ada)
	f.chart(f.finance, "Salaries total", "", f.ada)
	f.chart(payroll, "Salaries by team", "", f.ada)
	salaries := &glintv1.SearchRequest{Query: "salaries"}

	f.want(f.ben, salaries)
	if got := f.creators(f.ben); !slices.Equal(got, []string{"Ben"}) {
		t.Errorf("Ben sees creators %q", got)
	}

	// Ben gets Payroll alone. Finance only shows the way there.
	f.grant(payroll, f.ben)
	r := f.want(f.ben, salaries, "Salaries by team")[0]
	if !slices.Equal(r.FolderPath, []string{"Finance", "Payroll"}) {
		t.Errorf("got %v", r)
	}
	f.want(f.ben, &glintv1.SearchRequest{Query: "finance"})
	if got := f.creators(f.ben); !slices.Equal(got, []string{"Ada", "Ben"}) {
		t.Errorf("Ben sees creators %q", got)
	}

	f.revoke(payroll, f.ben)
	f.want(f.ben, salaries)

	// Someone else's My Folder goes by their name, once it's shared.
	mine := f.insert(`SELECT id::text FROM folders WHERE owner_id = $1`, id(f.ben))
	f.chart(mine, "Ideas", "", f.ben)
	f.want(f.ada, &glintv1.SearchRequest{Query: "ideas"})
	f.grant(mine, f.ada)
	f.want(f.ada, &glintv1.SearchRequest{Query: "bens folder"}, "Ben’s Folder")
	if r := f.want(f.ada, &glintv1.SearchRequest{Query: "ideas"}, "Ideas")[0]; !slices.Equal(r.FolderPath, []string{"Ben’s Folder"}) {
		t.Errorf("got %v", r)
	}
	f.want(f.ben, &glintv1.SearchRequest{Query: "my folder"}, "My Folder")

	// A chart or dashboard shared on its own is found, without its folder's name.
	totals := f.chart(f.finance, "Salaries shared", "", f.ada)
	board := f.dashboard(f.finance, "Salaries board", f.ada)
	f.exec(`INSERT INTO chart_grants (chart_id, user_id, level) VALUES ($1, $2, 1)`, totals, id(f.ben))
	f.exec(`INSERT INTO dashboard_grants (dashboard_id, user_id, level) VALUES ($1, $2, 1)`, board, id(f.ben))
	for _, r := range f.want(f.ben, salaries, "Salaries board", "Salaries shared") {
		if len(r.FolderPath) != 0 {
			t.Errorf("got %v", r)
		}
	}
	f.open(f.ben, glintv1.SearchKind_SEARCH_KIND_CHART, totals)

	// An Admin finds no more than anyone else.
	admin := auth.WithUser(t.Context(), auth.User{ID: id(f.ben), Role: auth.RoleAdmin})
	f.want(admin, salaries, "Salaries board", "Salaries shared")
}

func TestManyResults(t *testing.T) {
	f := newFixture(t)
	f.exec(`INSERT INTO charts (folder_id, name, sql, config) SELECT $1, 'Report ' || i, '', '{}' FROM generate_series(1, 60) i`, f.finance)
	res := f.search(f.ada, &glintv1.SearchRequest{Query: "report"})
	if len(res.Results) != MaxResults || res.Total != 60 {
		t.Errorf("got %d of %d", len(res.Results), res.Total)
	}
	// Whoever made these is gone.
	if res.Results[0].CreatedBy != "" {
		t.Errorf("got %v", res.Results[0])
	}
}

func (f *fixture) open(ctx context.Context, kind glintv1.SearchKind, id string) {
	f.t.Helper()
	if _, err := f.service.RecordOpened(ctx, connect.NewRequest(&glintv1.RecordOpenedRequest{Kind: kind, Id: id})); err != nil {
		f.t.Fatal(err)
	}
}

func (f *fixture) wantRecent(ctx context.Context, want ...string) {
	f.t.Helper()
	res, err := f.service.ListRecentlyOpened(ctx, connect.NewRequest(&glintv1.ListRecentlyOpenedRequest{}))
	if err != nil {
		f.t.Fatal(err)
	}
	if got := names(res.Msg.Results); !slices.Equal(got, want) {
		f.t.Fatalf("got %q, want %q", got, want)
	}
}

func TestRecentlyOpened(t *testing.T) {
	f := newFixture(t)
	revenue, overview := f.chart(f.finance, "Revenue", "", f.ada), f.dashboard(f.finance, "Overview", f.ada)
	f.wantRecent(f.ada)
	f.open(f.ada, chartKind, revenue)
	f.open(f.ada, dashboardKind, overview)
	f.wantRecent(f.ada, "Overview", "Revenue")
	// Each is listed once, where it was opened last.
	f.open(f.ada, chartKind, revenue)
	f.wantRecent(f.ada, "Revenue", "Overview")
	f.wantRecent(f.ben)

	for kind, id := range map[glintv1.SearchKind]string{chartKind: revenue, dashboardKind: "nope"} {
		if _, err := f.service.RecordOpened(f.ben, connect.NewRequest(&glintv1.RecordOpenedRequest{Kind: kind, Id: id})); connect.CodeOf(err) != connect.CodeNotFound {
			t.Errorf("Ben opened something he can't see: %v", err)
		}
	}
	for _, kind := range []glintv1.SearchKind{0, folderKind, 99} {
		if _, err := f.service.RecordOpened(f.ada, connect.NewRequest(&glintv1.RecordOpenedRequest{Kind: kind, Id: f.finance})); connect.CodeOf(err) != connect.CodeInvalidArgument {
			t.Errorf("%v: %v", kind, err)
		}
	}

	// Losing access hides it, and deleting it removes it.
	f.grant(f.finance, f.ben)
	f.open(f.ben, chartKind, revenue)
	f.wantRecent(f.ben, "Revenue")
	f.revoke(f.finance, f.ben)
	f.wantRecent(f.ben)
	f.grant(f.finance, f.ben)
	f.wantRecent(f.ben, "Revenue")
	f.exec(`DELETE FROM charts`)
	f.wantRecent(f.ben)
	f.wantRecent(f.ada, "Overview")

	// Ten are listed, and fifty kept.
	for i := range 55 {
		f.open(f.ada, chartKind, f.chart(f.finance, fmt.Sprint("Chart ", i), "", f.ada))
	}
	var want []string
	for i := range 10 {
		want = append(want, fmt.Sprint("Chart ", 54-i))
	}
	f.wantRecent(f.ada, want...)
	if n := f.insert(`SELECT count(*)::text FROM recently_opened WHERE user_id = $1`, id(f.ada)); n != "50" {
		t.Errorf("kept %s", n)
	}
}

// How long a search takes with many items, for the spec. Run it with
// GLINT_TIME_SEARCH=1; timing isn't steady enough to pass or fail on.
func TestSearchSpeed(t *testing.T) {
	if os.Getenv("GLINT_TIME_SEARCH") == "" {
		t.Skip("set GLINT_TIME_SEARCH=1 to time searches")
	}
	f := newFixture(t)
	f.exec(`INSERT INTO folders (parent_id, name, created_by) SELECT $1, 'Folder ' || i, $2 FROM generate_series(1, 200) i`, f.finance, id(f.ada))
	for _, total := range []int{5000, 20000} {
		f.exec(`DELETE FROM dashboards`)
		f.exec(`DELETE FROM charts`)
		// Nine in ten are charts, and dashboards have eight charts each.
		f.exec(`WITH places AS (SELECT array_agg(id) ids FROM folders WHERE parent_id = $1)
			INSERT INTO charts (folder_id, name, description, sql, config, created_by)
			SELECT ids[1 + i % 200],
				(ARRAY['Monthly','Weekly','Daily','Total','Average'])[1+i%5]||' '||(ARRAY['revenue','orders','customers','refunds','inventory','churn','sales'])[1+i%7]||' by '||(ARRAY['city','region','product','channel'])[1+i%4]||' '||i,
				'Shows how this changed over the period, for the '||(ARRAY['finance','growth','support'])[1+i%3]||' team',
				repeat('SELECT 1 ', 200), '{"type": "series"}', $2 FROM places, generate_series(1, $3::int) i`, f.finance, id(f.ada), total*9/10)
		f.exec(`WITH places AS (SELECT array_agg(id) ids FROM folders WHERE parent_id = $1)
			INSERT INTO dashboards (folder_id, name, created_by) SELECT ids[1 + i % 200], 'Overview ' || i, $2 FROM places, generate_series(1, $3::int) i`, f.finance, id(f.ada), total/10)
		f.exec(`INSERT INTO dashboard_charts (id, dashboard_id, position, title, sql, config, grid_column, grid_row, width, height)
			SELECT gen_random_uuid(), d.id, i, 'Orders by region ' || i, repeat('SELECT 1 ', 200), '{}', 0, 0, 8, 6 FROM dashboards d, generate_series(1, 8) i`)
		// And two texts, of about 600 characters.
		f.exec(`INSERT INTO dashboard_texts (id, dashboard_id, markdown, grid_column, grid_row, width, height)
			SELECT gen_random_uuid(), d.id, '## Notes '||i||E'\n\n'||repeat('- We **aim** for steady growth, see [the plan](https://a.example/plan)'||E'\n', 9), 0, i * 4, 32, 4 FROM dashboards d, generate_series(1, 2) i`)
		f.exec(`ANALYZE`)
		for _, query := range []string{"", "rev", "revnue", "revnue regoin", "weekly custmers by prodcut"} {
			var times []time.Duration
			var found int32
			for range 20 {
				start := time.Now()
				found = f.search(f.ada, &glintv1.SearchRequest{Query: query}).Total
				times = append(times, time.Since(start))
			}
			slices.Sort(times)
			t.Logf("%d items, %q: %d found, median %v, worst %v", total, query, found, times[10], times[19])
		}
	}
}
