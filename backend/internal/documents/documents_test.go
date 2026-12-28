package documents_test

import (
	"context"
	"errors"
	"net/url"
	"slices"
	"strings"
	"sync"
	"testing"

	"connectrpc.com/connect"
	"github.com/jackc/pgx/v5/pgxpool"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/charts"
	"github.com/falsaffa/glint/backend/internal/database"
	"github.com/falsaffa/glint/backend/internal/documents"
	"github.com/falsaffa/glint/backend/internal/filters"
	"github.com/falsaffa/glint/backend/internal/folders"
	"github.com/falsaffa/glint/backend/internal/search"
	"github.com/falsaffa/glint/backend/internal/testdb"
	"github.com/falsaffa/glint/backend/migrations"
)

type fixture struct {
	*documents.Service
	runner  *runner
	charts  *charts.Service
	folders *folders.Service
	search  *search.Service
	pool    *pgxpool.Pool
}

// runner finds the conditions in SQL, as the real one does without a schema,
// and keeps what it was asked to run instead of running it.
type runner struct {
	mu  sync.Mutex
	ran []ran
}

type ran struct {
	sql    string
	values []*glintv1.FilterValue
}

func (*runner) FindTargets(_ context.Context, _, sql string) (filters.Result, error) {
	return filters.Find(filters.Postgres, sql, nil), nil
}

func (r *runner) Run(_ context.Context, _, sql string, values []*glintv1.FilterValue) (*glintv1.QueryResult, *glintv1.QueryError, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.ran = append(r.ran, ran{sql, values})
	return &glintv1.QueryResult{Columns: []*glintv1.ResultColumn{{Name: "city"}, {Name: "total"}}}, nil, nil
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	ctx := t.Context()
	pool, err := database.Open(ctx, testdb.New(t), "")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if _, err := database.Migrate(ctx, pool, migrations.FS); err != nil {
		t.Fatal(err)
	}
	r := &runner{}
	return &fixture{
		Service: &documents.Service{Store: documents.NewStore(pool, nil), Runner: r, BaseURL: &url.URL{Scheme: "https", Host: "glint.example.com"}},
		runner:  r,
		charts:  &charts.Service{Store: charts.NewStore(pool, nil)},
		folders: &folders.Service{Store: folders.NewStore(pool)},
		search:  &search.Service{Store: search.NewStore(pool)},
		pool:    pool,
	}
}

func (f *fixture) as(t *testing.T, subject string, role auth.Role) context.Context {
	t.Helper()
	store := auth.NewStore(f.pool)
	id := auth.Identity{Issuer: "test", Subject: subject, Email: subject + "@example.com", Name: subject}
	if _, err := store.AddUser(t.Context(), id, role); err != nil {
		t.Fatal(err)
	}
	token, err := store.SignIn(t.Context(), id)
	if err != nil {
		t.Fatal(err)
	}
	user, err := store.UserByToken(t.Context(), token)
	if err != nil {
		t.Fatal(err)
	}
	return auth.WithUser(t.Context(), user)
}

func (f *fixture) myFolder(t *testing.T, ctx context.Context) string {
	t.Helper()
	res, err := f.folders.ListFolders(ctx, connect.NewRequest(&glintv1.ListFoldersRequest{}))
	if err != nil {
		t.Fatal(err)
	}
	for _, folder := range res.Msg.Folders {
		if folder.MyFolder {
			return folder.Id
		}
	}
	t.Fatal("no My Folder")
	return ""
}

// connection adds a connection row directly, that everyone can query.
func (f *fixture) connection(t *testing.T, name string) string {
	t.Helper()
	var id string
	err := f.pool.QueryRow(t.Context(), `
		INSERT INTO connections (id, name, host, port, database_name, username, secret_encrypted, ssl_mode)
		VALUES (gen_random_uuid(), $1, 'db', 5432, 'shop', 'reader', '\x00', 'disable') RETURNING id`, name).Scan(&id)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.pool.Exec(t.Context(), `
		INSERT INTO connection_grants (connection_id, group_id) SELECT $1, id FROM groups WHERE everyone`, id); err != nil {
		t.Fatal(err)
	}
	return id
}

const (
	config     = `{"version": 1, "type": "pie", "slices": {"column": "city"}, "value": {"column": "total"}}`
	refundsSQL = "SELECT city, sum(total) AS total FROM refunds WHERE refunded_at >= '2026-12-01' AND status = 'paid' GROUP BY city"
	dateFilter = "6f1f3c1e-5f6b-4f7e-9a59-0d7b0a1d2c3e"
	textFilter = "0b6c7c8e-1d5a-4c3e-8f2a-9e1b2c3d4e5f"
)

func text(markdown string) *glintv1.DocumentBlock {
	return &glintv1.DocumentBlock{Content: &glintv1.DocumentBlock_Text{Text: &glintv1.DocumentText{Markdown: markdown}}}
}

func chart(title, connectionID string) *glintv1.DocumentChart {
	return &glintv1.DocumentChart{
		Title: title, ConnectionId: connectionID, Query: refundsSQL, Config: config,
		Filters: []*glintv1.ChartFilter{
			{Id: dateFilter, Name: "Refunded at", Targets: []string{"main/where/refunded_at"}},
			{Id: textFilter, Name: "Status", Kind: glintv1.FilterKind_FILTER_KIND_TEXT, Targets: []string{"main/where/status"}},
		},
	}
}

// table is a block of rows of cells, each written as "text" or "text|align".
func table(headerRow, headerColumn bool, rows ...[]string) *glintv1.DocumentBlock {
	t := &glintv1.DocumentTable{HeaderRow: headerRow, HeaderColumn: headerColumn}
	aligns := map[string]glintv1.TableAlign{
		"left": glintv1.TableAlign_TABLE_ALIGN_LEFT, "center": glintv1.TableAlign_TABLE_ALIGN_CENTER, "right": glintv1.TableAlign_TABLE_ALIGN_RIGHT,
	}
	for _, r := range rows {
		row := &glintv1.DocumentTableRow{}
		for _, c := range r {
			markdown, align, _ := strings.Cut(c, "|")
			row.Cells = append(row.Cells, &glintv1.DocumentTableCell{Markdown: markdown, Align: aligns[align]})
		}
		t.Rows = append(t.Rows, row)
	}
	return &glintv1.DocumentBlock{Content: &glintv1.DocumentBlock_Table{Table: t}}
}

func row(list ...*glintv1.DocumentChart) *glintv1.DocumentBlock {
	r := &glintv1.FigureRow{Height: 360, Split: 6}
	for _, c := range list {
		r.Figures = append(r.Figures, &glintv1.Figure{Content: &glintv1.Figure_Chart{Chart: c}})
	}
	return &glintv1.DocumentBlock{Content: &glintv1.DocumentBlock_Row{Row: r}}
}

func link(kind glintv1.LinkKind, id string) *glintv1.DocumentBlock {
	return &glintv1.DocumentBlock{Content: &glintv1.DocumentBlock_Link{Link: &glintv1.LinkCard{Kind: kind, TargetId: id}}}
}

func dec14() *glintv1.FilterValue {
	return &glintv1.FilterValue{Value: &glintv1.FilterValue_Time{Time: &glintv1.TimeRange{Range: &glintv1.TimeRange_Absolute{
		Absolute: &glintv1.AbsoluteRange{From: &glintv1.TimeBound{Value: "2026-12-14", Inclusive: true}, To: &glintv1.TimeBound{Value: "2026-12-15"}},
	}}}}
}

func paid() *glintv1.FilterValue {
	return &glintv1.FilterValue{Value: &glintv1.FilterValue_Text{Text: &glintv1.TextValues{Values: []string{"paid"}}}}
}

func (f *fixture) create(t *testing.T, ctx context.Context, folderID string, in *glintv1.DocumentInput) *glintv1.Document {
	t.Helper()
	res, err := f.CreateDocument(ctx, connect.NewRequest(&glintv1.CreateDocumentRequest{FolderId: folderID, Input: in}))
	if err != nil {
		t.Fatal(err)
	}
	return res.Msg.Document
}

func (f *fixture) get(ctx context.Context, id string) (*glintv1.Document, error) {
	res, err := f.GetDocument(ctx, connect.NewRequest(&glintv1.GetDocumentRequest{Id: id}))
	if err != nil {
		return nil, err
	}
	return res.Msg.Document, nil
}

func (f *fixture) update(ctx context.Context, d *glintv1.Document, in *glintv1.DocumentInput) (*glintv1.Document, error) {
	res, err := f.UpdateDocument(ctx, connect.NewRequest(&glintv1.UpdateDocumentRequest{Id: d.Id, Version: d.Version, Input: in}))
	if err != nil {
		return nil, err
	}
	return res.Msg.Document, nil
}

func code(err error) connect.Code {
	var e *connect.Error
	if errors.As(err, &e) {
		return e.Code()
	}
	return connect.CodeUnknown
}

func TestDocumentsAreSavedWithTheirBlocks(t *testing.T) {
	f := newFixture(t)
	ctx := f.as(t, "ada", auth.RoleAdmin)
	shop := f.connection(t, "Shop")
	refunds := chart("Refunds by city", shop)
	refunds.Caption = " Most came from **Leeds**. "
	refunds.FixedValues = []*glintv1.DashboardFilterValue{{FilterId: dateFilter, Value: dec14()}, {FilterId: textFilter, Value: paid()}}
	d := f.create(t, ctx, f.myFolder(t, ctx), &glintv1.DocumentInput{
		Name: " Why refunds rose ", Description: "On December 14",
		Tags:   []string{"refunds", " Holiday  sale ", "Refunds"},
		Blocks: []*glintv1.DocumentBlock{text("# What happened"), row(refunds, chart("Orders", shop)), text("They fell back after a day.")},
	})
	if d.Name != "Why refunds rose" || d.Version != 1 || d.CreatedBy != "ada" || len(d.Blocks) != 3 {
		t.Fatalf("created %+v", d)
	}
	if strings.Join(d.Tags, ",") != "refunds,Holiday sale" {
		t.Errorf("tags are %q: they're tidied, and kept as first written", d.Tags)
	}
	figures := d.Blocks[1].GetRow().Figures
	saved := figures[0].GetChart()
	if len(figures) != 2 || saved.Id == "" || saved.Caption != "Most came from **Leeds**." || figures[1].GetChart().Title != "Orders" {
		t.Fatalf("row %+v", d.Blocks[1])
	}
	if len(saved.FixedValues) != 2 || saved.FixedValues[0].Value.GetTime().GetAbsolute().From.Value != "2026-12-14" ||
		saved.FixedValues[1].Value.GetText().Values[0] != "paid" {
		t.Errorf("fixed values %v", saved.FixedValues)
	}
	if !saved.CanQuery || saved.Query != refundsSQL {
		t.Errorf("Ada can query, and sees SQL: %+v", saved)
	}

	// Update replaces the body. What it keeps keeps its ids, and new things get theirs.
	kept := d.Blocks[1]
	kept.GetRow().Figures = kept.GetRow().Figures[:1]
	kept.GetRow().Height = 480
	updated, err := f.update(ctx, d, &glintv1.DocumentInput{Name: "Why refunds rose", Blocks: []*glintv1.DocumentBlock{kept, text("New text")}})
	if err != nil {
		t.Fatal(err)
	}
	if updated.Version != 2 || len(updated.Blocks) != 2 || len(updated.Tags) != 0 {
		t.Fatalf("updated %+v", updated)
	}
	if updated.Blocks[0].Id != kept.Id || updated.Blocks[0].GetRow().Height != 480 || updated.Blocks[0].GetRow().Figures[0].GetChart().Id != saved.Id {
		t.Errorf("kept blocks keep their ids: %+v", updated.Blocks[0])
	}
	if updated.Blocks[1].Id == "" || updated.Blocks[1].GetText().Markdown != "New text" {
		t.Errorf("new text %+v", updated.Blocks[1])
	}

	// A copy into another document never shares a block or chart.
	copied := f.create(t, ctx, f.myFolder(t, ctx), &glintv1.DocumentInput{Name: "Copy", Blocks: updated.Blocks})
	if copied.Blocks[0].Id == kept.Id || copied.Blocks[0].GetRow().Figures[0].GetChart().Id == saved.Id {
		t.Errorf("a copy shares ids: %+v", copied.Blocks[0])
	}

	// An old version is refused, unless the person agreed to overwrite it.
	if _, err := f.update(ctx, d, &glintv1.DocumentInput{Name: "Old"}); code(err) != connect.CodeAborted {
		t.Errorf("saving over a newer version gave %v", err)
	}
	if _, err := f.UpdateDocument(ctx, connect.NewRequest(&glintv1.UpdateDocumentRequest{Id: d.Id, Version: 1, Overwrite: true, Input: &glintv1.DocumentInput{Name: "Old"}})); err != nil {
		t.Errorf("overwriting gave %v", err)
	}
}

func TestWhatADocumentCanHold(t *testing.T) {
	f := newFixture(t)
	ctx := f.as(t, "ada", auth.RoleAdmin)
	shop := f.connection(t, "Shop")
	mine := f.myFolder(t, ctx)
	save := func(blocks ...*glintv1.DocumentBlock) error {
		_, err := f.CreateDocument(ctx, connect.NewRequest(&glintv1.CreateDocumentRequest{FolderId: mine, Input: &glintv1.DocumentInput{Name: "Notes", Blocks: blocks}}))
		return err
	}
	tooTall := row(chart("Refunds", shop))
	tooTall.GetRow().Height = 820
	offStep := row(chart("Refunds", shop))
	offStep.GetRow().Height = 380
	badSplit := row(chart("Refunds", shop), chart("Orders", shop))
	badSplit.GetRow().Split = 10
	twoParagraphs := chart("Refunds", shop)
	twoParagraphs.Caption = "One.\n\nTwo."
	unknownFilter := chart("Refunds", shop)
	unknownFilter.FixedValues = []*glintv1.DashboardFilterValue{{FilterId: "1b6c7c8e-1d5a-4c3e-8f2a-9e1b2c3d4e5f", Value: paid()}}
	wrongKind := chart("Refunds", shop)
	wrongKind.FixedValues = []*glintv1.DashboardFilterValue{{FilterId: dateFilter, Value: paid()}}
	twice := chart("Refunds", shop)
	twice.FixedValues = []*glintv1.DashboardFilterValue{{FilterId: textFilter, Value: paid()}, {FilterId: textFilter, Value: paid()}}
	notInSQL := chart("Refunds", shop)
	notInSQL.Query = "SELECT city, total FROM refunds"
	for name, blocks := range map[string][]*glintv1.DocumentBlock{
		"empty text":                {text("  \n ")},
		"an empty row":              {row()},
		"three charts in a row":     {row(chart("A", shop), chart("B", shop), chart("C", shop))},
		"a row too tall":            {tooTall},
		"a height off its steps":    {offStep},
		"a split past nine":         {badSplit},
		"a caption of two pieces":   {row(twoParagraphs)},
		"a value for no filter":     {row(unknownFilter)},
		"a value of the wrong kind": {row(wrongKind)},
		"two values for a filter":   {row(twice)},
		"a filter not in its SQL":   {row(notInSQL)},
		"text over 20,000":          {text(strings.Repeat("a", 20_001))},
		"a card of no kind":         {link(glintv1.LinkKind_LINK_KIND_UNSPECIFIED, "")},
	} {
		if err := save(blocks...); err == nil {
			t.Errorf("%s was saved", name)
		}
	}
	many := make([]*glintv1.DocumentBlock, 26)
	for i := range many {
		many[i] = row(chart("A", shop), chart("B", shop))
	}
	if err := save(many...); code(err) != connect.CodeInvalidArgument || !strings.Contains(err.Error(), "at most 50 charts") {
		t.Errorf("52 charts gave %v", err)
	}
	if err := save(many[:25]...); err != nil {
		t.Errorf("50 charts gave %v", err)
	}
	var tags []string
	for i := range 21 {
		tags = append(tags, strings.Repeat("t", i+1))
	}
	_, err := f.CreateDocument(ctx, connect.NewRequest(&glintv1.CreateDocumentRequest{FolderId: mine, Input: &glintv1.DocumentInput{Name: "Notes", Tags: tags}}))
	if code(err) != connect.CodeInvalidArgument {
		t.Errorf("21 tags gave %v", err)
	}
}

func TestLinkCardsShowOnlyWhatTheReaderCanOpen(t *testing.T) {
	f := newFixture(t)
	ada := f.as(t, "ada", auth.RoleAdmin)
	ben := f.as(t, "ben", auth.RoleEditor)
	adaFolder := f.myFolder(t, ada)
	made, err := f.charts.CreateChart(ada, connect.NewRequest(&glintv1.CreateChartRequest{FolderId: adaFolder, Input: &glintv1.ChartInput{
		Name: "Secret revenue", Description: "Only for Ada", Query: "SELECT 1", Config: config,
	}}))
	if err != nil {
		t.Fatal(err)
	}
	secret := made.Msg.Chart.Id
	other := f.create(t, ada, adaFolder, &glintv1.DocumentInput{Name: "Last year's sale"})

	// Ben can't put a card to Ada's chart in his own document: he can't open it.
	benFolder := f.myFolder(t, ben)
	_, err = f.CreateDocument(ben, connect.NewRequest(&glintv1.CreateDocumentRequest{FolderId: benFolder, Input: &glintv1.DocumentInput{
		Name: "Notes", Blocks: []*glintv1.DocumentBlock{link(glintv1.LinkKind_LINK_KIND_CHART, secret)},
	}}))
	if code(err) != connect.CodePermissionDenied {
		t.Errorf("a card to a chart Ben can't open gave %v", err)
	}

	// Ada can, and shares the document with Ben.
	d := f.create(t, ada, adaFolder, &glintv1.DocumentInput{Name: "Why refunds rose", Blocks: []*glintv1.DocumentBlock{
		link(glintv1.LinkKind_LINK_KIND_CHART, secret), link(glintv1.LinkKind_LINK_KIND_DOCUMENT, other.Id),
	}})
	card := d.Blocks[0].GetLink()
	if card.Target.State != glintv1.LinkState_LINK_STATE_OPEN || card.Target.Name != "Secret revenue" || card.Target.ChartType != "pie" || card.Target.FolderName == "" {
		t.Errorf("Ada sees %+v", card.Target)
	}
	_, err = f.SetDocumentGrants(ada, connect.NewRequest(&glintv1.SetDocumentGrantsRequest{DocumentId: d.Id, Grants: []*glintv1.FolderGrant{{
		Principal: &glintv1.Principal{Who: &glintv1.Principal_UserId{UserId: auth.CurrentUser(ben).ID}},
		Level:     glintv1.FolderAccess_FOLDER_ACCESS_EDITOR,
	}}}))
	if err != nil {
		t.Fatal(err)
	}
	seen, err := f.get(ben, d.Id)
	if err != nil {
		t.Fatal(err)
	}
	if target := seen.Blocks[0].GetLink().Target; target.State != glintv1.LinkState_LINK_STATE_NO_ACCESS || target.Name != "" || target.Description != "" || target.ChartType != "" {
		t.Errorf("Ben, who can't open the chart, sees %+v", target)
	}
	if seen.FolderId != "" || seen.FolderAccess != glintv1.FolderAccess_FOLDER_ACCESS_UNSPECIFIED || seen.Access != glintv1.FolderAccess_FOLDER_ACCESS_EDITOR {
		t.Errorf("Ben, shared the document on its own, sees folder %q, %v, %v", seen.FolderId, seen.FolderAccess, seen.Access)
	}

	// Ben can still save the document with the card he can't open: it was there already.
	in := &glintv1.DocumentInput{Name: seen.Name, Blocks: append(seen.Blocks, text("Ben's notes"))}
	saved, err := f.update(ben, seen, in)
	if err != nil {
		t.Fatalf("Ben saving the card that was there gave %v", err)
	}

	// Deleting what a card points to keeps the card, which says so.
	if _, err := f.DeleteDocument(ada, connect.NewRequest(&glintv1.DeleteDocumentRequest{Id: other.Id})); err != nil {
		t.Fatal(err)
	}
	after, err := f.get(ada, saved.Id)
	if err != nil {
		t.Fatal(err)
	}
	gone := after.Blocks[1].GetLink()
	if gone.Kind != glintv1.LinkKind_LINK_KIND_DOCUMENT || gone.TargetId != "" || gone.Target.State != glintv1.LinkState_LINK_STATE_DELETED {
		t.Errorf("a card to a deleted document is %+v", gone)
	}
	// It can be saved as it is, but a new card to nothing can't.
	if _, err := f.update(ada, after, &glintv1.DocumentInput{Name: after.Name, Blocks: after.Blocks}); err != nil {
		t.Errorf("saving a card to a deleted item gave %v", err)
	}
	_, err = f.CreateDocument(ada, connect.NewRequest(&glintv1.CreateDocumentRequest{FolderId: adaFolder, Input: &glintv1.DocumentInput{
		Name: "Notes", Blocks: []*glintv1.DocumentBlock{link(glintv1.LinkKind_LINK_KIND_CHART, "")},
	}}))
	if code(err) != connect.CodeFailedPrecondition {
		t.Errorf("a new card to nothing gave %v", err)
	}
}

func captioned(block *glintv1.DocumentBlock, caption string) *glintv1.DocumentBlock {
	block.GetLink().Caption = caption
	return block
}

// A link card's caption is the document's own words, so a reader who can't
// open what it points to still reads it, and can change it.
func TestLinkCardsHaveCaptions(t *testing.T) {
	f := newFixture(t)
	ada := f.as(t, "ada", auth.RoleAdmin)
	ben := f.as(t, "ben", auth.RoleEditor)
	adaFolder := f.myFolder(t, ada)
	made, err := f.charts.CreateChart(ada, connect.NewRequest(&glintv1.CreateChartRequest{FolderId: adaFolder, Input: &glintv1.ChartInput{
		Name: "Secret revenue", Query: "SELECT 1", Config: config,
	}}))
	if err != nil {
		t.Fatal(err)
	}
	other := f.create(t, ada, adaFolder, &glintv1.DocumentInput{Name: "Last year's sale"})
	d := f.create(t, ada, adaFolder, &glintv1.DocumentInput{Name: "Why refunds rose", Blocks: []*glintv1.DocumentBlock{
		captioned(link(glintv1.LinkKind_LINK_KIND_CHART, made.Msg.Chart.Id), " Revenue fell **after** the hailstorm. "),
		captioned(link(glintv1.LinkKind_LINK_KIND_DOCUMENT, other.Id), "For comparison."),
		link(glintv1.LinkKind_LINK_KIND_DOCUMENT, other.Id),
	}})
	if got := []string{d.Blocks[0].GetLink().Caption, d.Blocks[1].GetLink().Caption, d.Blocks[2].GetLink().Caption}; !slices.Equal(got, []string{"Revenue fell **after** the hailstorm.", "For comparison.", ""}) {
		t.Errorf("the captions were saved as %q", got)
	}

	// Search finds the document by a card's caption.
	found, err := f.search.Search(ada, connect.NewRequest(&glintv1.SearchRequest{Query: "hailstorm"}))
	if err != nil {
		t.Fatal(err)
	}
	if len(found.Msg.Results) != 1 || found.Msg.Results[0].Id != d.Id || !strings.Contains(found.Msg.Results[0].TextMatch, "hailstorm") {
		t.Errorf("searching a caption found %v", found.Msg.Results)
	}

	// Ben can't open the chart, but reads the caption under its card, and changes it.
	_, err = f.SetDocumentGrants(ada, connect.NewRequest(&glintv1.SetDocumentGrantsRequest{DocumentId: d.Id, Grants: []*glintv1.FolderGrant{{
		Principal: &glintv1.Principal{Who: &glintv1.Principal_UserId{UserId: auth.CurrentUser(ben).ID}},
		Level:     glintv1.FolderAccess_FOLDER_ACCESS_EDITOR,
	}}}))
	if err != nil {
		t.Fatal(err)
	}
	seen, err := f.get(ben, d.Id)
	if err != nil {
		t.Fatal(err)
	}
	card := seen.Blocks[0].GetLink()
	if card.Target.State != glintv1.LinkState_LINK_STATE_NO_ACCESS || card.Caption != "Revenue fell **after** the hailstorm." {
		t.Errorf("Ben sees the card as %v, captioned %q", card.Target.State, card.Caption)
	}
	card.Caption = "Revenue fell after the storm."
	saved, err := f.update(ben, seen, &glintv1.DocumentInput{Name: seen.Name, Blocks: seen.Blocks})
	if err != nil {
		t.Fatalf("Ben changing a caption gave %v", err)
	}
	if got := saved.Blocks[0].GetLink().Caption; got != "Revenue fell after the storm." {
		t.Errorf("Ben's caption was saved as %q", got)
	}

	// A caption is one paragraph, of at most 1,000 characters, as a chart's is.
	for name, caption := range map[string]string{"two paragraphs": "One.\n\nTwo.", "1,001 characters": strings.Repeat("a", 1_001)} {
		_, err := f.update(ada, saved, &glintv1.DocumentInput{Name: saved.Name, Blocks: []*glintv1.DocumentBlock{
			captioned(link(glintv1.LinkKind_LINK_KIND_DOCUMENT, other.Id), caption),
		}})
		if code(err) != connect.CodeInvalidArgument {
			t.Errorf("a caption of %s gave %v", name, err)
		}
	}
}

func chartLink(id string, values ...*glintv1.DashboardFilterValue) *glintv1.DocumentBlock {
	return &glintv1.DocumentBlock{Content: &glintv1.DocumentBlock_Link{Link: &glintv1.LinkCard{
		Kind: glintv1.LinkKind_LINK_KIND_CHART, TargetId: id, FixedValues: values,
	}}}
}

func TestLinkedChartsAreShownWithTheirValues(t *testing.T) {
	f := newFixture(t)
	ada := f.as(t, "ada", auth.RoleAdmin)
	ben := f.as(t, "ben", auth.RoleEditor)
	adaFolder := f.myFolder(t, ada)
	made, err := f.charts.CreateChart(ada, connect.NewRequest(&glintv1.CreateChartRequest{FolderId: adaFolder, Input: &glintv1.ChartInput{
		Name: "Refunds by city", ConnectionId: f.connection(t, "Shop"), Query: refundsSQL, Config: config,
	}}))
	if err != nil {
		t.Fatal(err)
	}
	saved := made.Msg.Chart.Id
	// Its filters, as the chart editor would save them after finding them in the SQL.
	if _, err := f.pool.Exec(t.Context(), `UPDATE charts SET filters = $2 WHERE id = $1`, saved,
		`[{"id": "`+dateFilter+`", "name": "Refunded at", "targets": ["main/where/refunded_at"]},
		  {"id": "`+textFilter+`", "name": "Status", "kind": "text", "targets": ["main/where/status"]}]`); err != nil {
		t.Fatal(err)
	}
	dec := &glintv1.DashboardFilterValue{FilterId: dateFilter, Value: dec14()}

	// Values are checked against the chart's own filters.
	for name, block := range map[string]*glintv1.DocumentBlock{
		"a filter it doesn't have": chartLink(saved, &glintv1.DashboardFilterValue{FilterId: "f6d9a3b0-6a43-4f4e-9d77-1b2a3c4d5e6f", Value: dec14()}),
		"another kind of value":    chartLink(saved, &glintv1.DashboardFilterValue{FilterId: dateFilter, Value: paid()}),
		"two values for one":       chartLink(saved, dec, dec),
		"no value":                 chartLink(saved, &glintv1.DashboardFilterValue{FilterId: dateFilter}),
		"values on a dashboard": {Content: &glintv1.DocumentBlock_Link{Link: &glintv1.LinkCard{
			Kind: glintv1.LinkKind_LINK_KIND_DASHBOARD, TargetId: saved, FixedValues: []*glintv1.DashboardFilterValue{dec},
		}}},
	} {
		_, err := f.CreateDocument(ada, connect.NewRequest(&glintv1.CreateDocumentRequest{FolderId: adaFolder, Input: &glintv1.DocumentInput{
			Name: "Notes", Blocks: []*glintv1.DocumentBlock{block},
		}}))
		if code(err) != connect.CodeInvalidArgument {
			t.Errorf("%s gave %v", name, err)
		}
	}

	d := f.create(t, ada, adaFolder, &glintv1.DocumentInput{Name: "Why refunds rose", Blocks: []*glintv1.DocumentBlock{chartLink(saved, dec)}})
	card := d.Blocks[0].GetLink()
	if len(card.FixedValues) != 1 || card.FixedValues[0].FilterId != dateFilter || card.FixedValues[0].Value.GetTime() == nil {
		t.Errorf("the card's values are %v", card.FixedValues)
	}
	if card.Target.Config == "" || len(card.Target.Filters) != 2 || card.Target.ConnectionId == "" {
		t.Errorf("Ada sees %+v", card.Target)
	}

	// Ben, sharing the document but not the chart, learns nothing of it, its values included.
	_, err = f.SetDocumentGrants(ada, connect.NewRequest(&glintv1.SetDocumentGrantsRequest{DocumentId: d.Id, Grants: []*glintv1.FolderGrant{{
		Principal: &glintv1.Principal{Who: &glintv1.Principal_UserId{UserId: auth.CurrentUser(ben).ID}},
		Level:     glintv1.FolderAccess_FOLDER_ACCESS_EDITOR,
	}}}))
	if err != nil {
		t.Fatal(err)
	}
	seen, err := f.get(ben, d.Id)
	if err != nil {
		t.Fatal(err)
	}
	hidden := seen.Blocks[0].GetLink()
	if len(hidden.FixedValues) != 0 || hidden.Target.Config != "" || len(hidden.Target.Filters) != 0 || hidden.Target.ConnectionId != "" {
		t.Errorf("Ben sees %v and %+v", hidden.FixedValues, hidden.Target)
	}

	// He can't choose values for it, but saving what he was sent keeps Ada's.
	_, err = f.update(ben, seen, &glintv1.DocumentInput{Name: seen.Name, Blocks: []*glintv1.DocumentBlock{
		{Id: seen.Blocks[0].Id, Content: chartLink(saved, &glintv1.DashboardFilterValue{FilterId: textFilter, Value: paid()}).Content},
	}})
	if code(err) != connect.CodePermissionDenied {
		t.Errorf("Ben choosing values for a chart he can't open gave %v", err)
	}
	if _, err := f.update(ben, seen, &glintv1.DocumentInput{Name: seen.Name, Blocks: append(seen.Blocks, text("Ben's notes"))}); err != nil {
		t.Fatal(err)
	}
	after, err := f.get(ada, d.Id)
	if err != nil {
		t.Fatal(err)
	}
	if kept := after.Blocks[0].GetLink().FixedValues; len(kept) != 1 || kept[0].FilterId != dateFilter {
		t.Errorf("after Ben saved, the card's values are %v", kept)
	}

	// Ada changes them.
	status := &glintv1.DashboardFilterValue{FilterId: textFilter, Value: paid()}
	changed, err := f.update(ada, after, &glintv1.DocumentInput{Name: after.Name, Blocks: []*glintv1.DocumentBlock{
		{Id: after.Blocks[0].Id, Content: chartLink(saved, dec, status).Content},
	}})
	if err != nil {
		t.Fatal(err)
	}
	if got := changed.Blocks[0].GetLink().FixedValues; len(got) != 2 {
		t.Errorf("after Ada changed them, the card's values are %v", got)
	}
}

func TestWhoCanDoWhatWithADocument(t *testing.T) {
	f := newFixture(t)
	ada := f.as(t, "ada", auth.RoleAdmin)
	ben := f.as(t, "ben", auth.RoleEditor)
	vi := f.as(t, "vi", auth.RoleViewer)
	shop := f.connection(t, "Shop")
	adaFolder := f.myFolder(t, ada)
	d := f.create(t, ada, adaFolder, &glintv1.DocumentInput{Name: "Why refunds rose", Blocks: []*glintv1.DocumentBlock{row(chart("Refunds", shop))}})

	if _, err := f.get(ben, d.Id); code(err) != connect.CodeNotFound {
		t.Errorf("before sharing, Ben got %v", err)
	}
	_, err := f.SetDocumentGrants(ada, connect.NewRequest(&glintv1.SetDocumentGrantsRequest{DocumentId: d.Id, Grants: []*glintv1.FolderGrant{
		{Principal: &glintv1.Principal{Who: &glintv1.Principal_UserId{UserId: auth.CurrentUser(ben).ID}}, Level: glintv1.FolderAccess_FOLDER_ACCESS_VIEWER},
		{Principal: &glintv1.Principal{Who: &glintv1.Principal_UserId{UserId: auth.CurrentUser(vi).ID}}, Level: glintv1.FolderAccess_FOLDER_ACCESS_VIEWER},
	}}))
	if err != nil {
		t.Fatal(err)
	}
	seen, err := f.get(vi, d.Id)
	if err != nil {
		t.Fatal(err)
	}
	if c := seen.Blocks[0].GetRow().Figures[0].GetChart(); c.Query != "" || c.Title != "Refunds" {
		t.Errorf("the Viewer role sees %+v", c)
	}
	if _, err := f.update(ben, seen, &glintv1.DocumentInput{Name: "Mine now"}); code(err) != connect.CodePermissionDenied {
		t.Errorf("Ben, a Viewer of the document, saving it gave %v", err)
	}
	if _, err := f.DeleteDocument(ben, connect.NewRequest(&glintv1.DeleteDocumentRequest{Id: d.Id})); code(err) != connect.CodePermissionDenied {
		t.Errorf("Ben deleting it gave %v", err)
	}

	// Writing SQL needs Can query; keeping SQL as it was doesn't.
	if _, err := f.pool.Exec(t.Context(), `DELETE FROM connection_grants WHERE connection_id = $1`, shop); err != nil {
		t.Fatal(err)
	}
	benFolder := f.myFolder(t, ben)
	_, err = f.CreateDocument(ben, connect.NewRequest(&glintv1.CreateDocumentRequest{FolderId: benFolder, Input: &glintv1.DocumentInput{
		Name: "Notes", Blocks: []*glintv1.DocumentBlock{row(chart("Refunds", shop))},
	}}))
	if code(err) != connect.CodePermissionDenied || !strings.Contains(err.Error(), "can't query") {
		t.Errorf("new SQL without Can query gave %v", err)
	}
	full, err := f.get(ada, d.Id)
	if err != nil {
		t.Fatal(err)
	}
	full.Blocks[0].GetRow().Figures[0].GetChart().Caption = "Most from Leeds."
	if _, err := f.update(ada, full, &glintv1.DocumentInput{Name: full.Name, Blocks: full.Blocks}); err != nil {
		t.Errorf("keeping its SQL as it was gave %v", err)
	}
}

func TestDocumentsElsewhereInGlint(t *testing.T) {
	f := newFixture(t)
	ctx := f.as(t, "ada", auth.RoleAdmin)
	shop := f.connection(t, "Shop")
	res, err := f.folders.CreateFolder(ctx, connect.NewRequest(&glintv1.CreateFolderRequest{Name: "Finance"}))
	if err != nil {
		t.Fatal(err)
	}
	finance := res.Msg.Folder.Id
	refunds := chart("Refunds", shop)
	refunds.Caption = "Most came from Leeds, after the storm."
	d := f.create(t, ctx, finance, &glintv1.DocumentInput{
		Name: "Holiday review", Description: "How December went",
		Blocks: []*glintv1.DocumentBlock{text("Refunds rose after the **flood** in York."), row(refunds, chart("Orders", shop))},
	})

	// Folder contents list it, with how many charts it holds.
	list, err := f.charts.ListCharts(ctx, connect.NewRequest(&glintv1.ListChartsRequest{FolderId: finance}))
	if err != nil {
		t.Fatal(err)
	}
	if len(list.Msg.Documents) != 1 || list.Msg.Documents[0].Name != "Holiday review" || list.Msg.Documents[0].ChartCount != 2 {
		t.Errorf("Finance holds %v", list.Msg.Documents)
	}

	// Search finds it by its text, a caption, and a chart's title.
	for query, want := range map[string]func(*glintv1.SearchResult) bool{
		"flood":  func(r *glintv1.SearchResult) bool { return r.TextMatch != "" && !strings.Contains(r.TextMatch, "**") },
		"storm":  func(r *glintv1.SearchResult) bool { return strings.Contains(r.TextMatch, "storm") },
		"orders": func(r *glintv1.SearchResult) bool { return r.ChartMatch == "Orders" },
	} {
		found, err := f.search.Search(ctx, connect.NewRequest(&glintv1.SearchRequest{Query: query}))
		if err != nil {
			t.Fatal(err)
		}
		if len(found.Msg.Results) != 1 || found.Msg.Results[0].Kind != glintv1.SearchKind_SEARCH_KIND_DOCUMENT || !want(found.Msg.Results[0]) {
			t.Errorf("searching %q found %v", query, found.Msg.Results)
		}
	}

	// A folder with a document in it can't be deleted.
	if _, err := f.folders.DeleteFolder(ctx, connect.NewRequest(&glintv1.DeleteFolderRequest{Id: finance})); err == nil {
		t.Error("a folder with a document was deleted")
	}

	// Deleting the connection counts the document's charts, and keeps them.
	count, err := f.charts.Store.Count(t.Context(), shop)
	if err != nil || count != 2 {
		t.Errorf("the connection is used by %d, %v", count, err)
	}
	if _, err := f.pool.Exec(t.Context(), `DELETE FROM connections WHERE id = $1`, shop); err != nil {
		t.Fatal(err)
	}
	after, err := f.get(ctx, d.Id)
	if err != nil {
		t.Fatal(err)
	}
	if c := after.Blocks[1].GetRow().Figures[0].GetChart(); c.ConnectionId != "" || c.Query != refundsSQL {
		t.Errorf("after its connection went, the chart is %+v", c)
	}

	// Deleting the document deletes its charts.
	if _, err := f.DeleteDocument(ctx, connect.NewRequest(&glintv1.DeleteDocumentRequest{Id: d.Id})); err != nil {
		t.Fatal(err)
	}
	var left int
	if err := f.pool.QueryRow(t.Context(), `SELECT count(*) FROM document_charts`).Scan(&left); err != nil || left != 0 {
		t.Errorf("%d charts left, %v", left, err)
	}
}

func TestDocumentChartsRunWithTheirFixedValues(t *testing.T) {
	f := newFixture(t)
	ada := f.as(t, "ada", auth.RoleAdmin)
	vi := f.as(t, "vi", auth.RoleViewer)
	ben := f.as(t, "ben", auth.RoleEditor)
	shop := f.connection(t, "Shop")
	refunds := chart("Refunds by city", shop)
	refunds.FixedValues = []*glintv1.DashboardFilterValue{{FilterId: textFilter, Value: paid()}}
	d := f.create(t, ada, f.myFolder(t, ada), &glintv1.DocumentInput{Name: "Why refunds rose", Blocks: []*glintv1.DocumentBlock{row(refunds, chart("Orders", shop))}})
	figures := d.Blocks[0].GetRow().Figures
	run := func(ctx context.Context, documentID, chartID string) (*glintv1.RunDocumentChartResponse, error) {
		res, err := f.RunDocumentChart(ctx, connect.NewRequest(&glintv1.RunDocumentChartRequest{DocumentId: documentID, ChartId: chartID}))
		if err != nil {
			return nil, err
		}
		return res.Msg, nil
	}

	// Someone with the document shared with them runs its charts with the server's SQL, though the Viewer role never sees it.
	if _, err := f.SetDocumentGrants(ada, connect.NewRequest(&glintv1.SetDocumentGrantsRequest{DocumentId: d.Id, Grants: []*glintv1.FolderGrant{
		{Principal: &glintv1.Principal{Who: &glintv1.Principal_UserId{UserId: auth.CurrentUser(vi).ID}}, Level: glintv1.FolderAccess_FOLDER_ACCESS_VIEWER},
	}})); err != nil {
		t.Fatal(err)
	}
	res, err := run(vi, d.Id, figures[0].GetChart().Id)
	if err != nil || res.GetResult() == nil {
		t.Fatalf("running it gave %v, %v", res, err)
	}
	last := f.runner.ran[len(f.runner.ran)-1]
	if last.sql != refundsSQL || len(last.values) != 1 || last.values[0].Name != "Status" ||
		strings.Join(last.values[0].Targets, ",") != "main/where/status" || last.values[0].GetText().GetValues()[0] != "paid" {
		t.Errorf("ran %q with %v", last.sql, last.values)
	}
	if _, err := run(vi, d.Id, figures[1].GetChart().Id); err != nil {
		t.Fatal(err)
	}
	if last := f.runner.ran[len(f.runner.ran)-1]; len(last.values) != 0 {
		t.Errorf("a chart with no fixed values ran with %v", last.values)
	}

	before := len(f.runner.ran)
	if _, err := run(ben, d.Id, figures[0].GetChart().Id); code(err) != connect.CodeNotFound {
		t.Errorf("someone who can't open the document got %v", err)
	}
	other := f.create(t, ada, f.myFolder(t, ada), &glintv1.DocumentInput{Name: "Another"})
	if _, err := run(ada, other.Id, figures[0].GetChart().Id); code(err) != connect.CodeNotFound {
		t.Errorf("a chart from another document gave %v", err)
	}
	if _, err := run(ada, d.Id, "not an id"); code(err) != connect.CodeNotFound {
		t.Errorf("a bad chart id gave %v", err)
	}
	if _, err := f.pool.Exec(t.Context(), `DELETE FROM connections WHERE id = $1`, shop); err != nil {
		t.Fatal(err)
	}
	if _, err := run(ada, d.Id, figures[0].GetChart().Id); code(err) != connect.CodeFailedPrecondition {
		t.Errorf("a chart whose connection was deleted gave %v", err)
	}
	if len(f.runner.ran) != before {
		t.Errorf("%d charts ran that shouldn't have", len(f.runner.ran)-before)
	}
}

func TestOpenedDocumentChartsRunWithTheValuesChosen(t *testing.T) {
	f := newFixture(t)
	ada := f.as(t, "ada", auth.RoleAdmin)
	shop := f.connection(t, "Shop")
	refunds := chart("Refunds by city", shop)
	refunds.FixedValues = []*glintv1.DashboardFilterValue{{FilterId: textFilter, Value: paid()}}
	d := f.create(t, ada, f.myFolder(t, ada), &glintv1.DocumentInput{Name: "Why refunds rose", Blocks: []*glintv1.DocumentBlock{row(refunds)}})
	chartID := d.Blocks[0].GetRow().Figures[0].GetChart().Id
	run := func(values ...*glintv1.DashboardFilterValue) *glintv1.RunDocumentChartResponse {
		t.Helper()
		res, err := f.RunDocumentChart(ada, connect.NewRequest(&glintv1.RunDocumentChartRequest{DocumentId: d.Id, ChartId: chartID, ChartFilters: values}))
		if err != nil {
			t.Fatal(err)
		}
		return res.Msg
	}

	// The values chosen replace the fixed ones: the status a reader cleared isn't kept.
	if res := run(&glintv1.DashboardFilterValue{FilterId: dateFilter, Value: dec14()}); res.GetResult() == nil {
		t.Fatalf("running it gave %v", res)
	}
	last := f.runner.ran[len(f.runner.ran)-1]
	if last.sql != refundsSQL || len(last.values) != 1 || last.values[0].Name != "Refunded at" ||
		strings.Join(last.values[0].Targets, ",") != "main/where/refunded_at" || last.values[0].GetTime() == nil {
		t.Errorf("ran %q with %v", last.sql, last.values)
	}

	// With every value cleared, none are kept, the fixed ones included.
	res, err := f.RunDocumentChart(ada, connect.NewRequest(&glintv1.RunDocumentChartRequest{DocumentId: d.Id, ChartId: chartID, NoFixedValues: true}))
	if err != nil || res.Msg.GetResult() == nil {
		t.Fatalf("running it with no values gave %v, %v", res, err)
	}
	if last := f.runner.ran[len(f.runner.ran)-1]; len(last.values) != 0 {
		t.Errorf("with no values it ran with %v", last.values)
	}

	before := len(f.runner.ran)
	for _, c := range []struct {
		why    string
		values []*glintv1.DashboardFilterValue
		says   string
	}{
		{"a filter it doesn't have", []*glintv1.DashboardFilterValue{{FilterId: "f0000000-0000-4000-8000-000000000000", Value: paid()}}, "doesn't have one of the filters"},
		{"a filter twice", []*glintv1.DashboardFilterValue{{FilterId: textFilter, Value: paid()}, {FilterId: textFilter, Value: paid()}}, "doesn't have one of the filters"},
		{"no value", []*glintv1.DashboardFilterValue{{FilterId: textFilter}}, "Choose a value for the filter “Status”"},
		{"text for a date", []*glintv1.DashboardFilterValue{{FilterId: dateFilter, Value: paid()}}, "“Refunded at” has another kind of value"},
	} {
		if message := run(c.values...).GetError().GetMessage(); !strings.Contains(message, c.says) {
			t.Errorf("%s gave %q", c.why, message)
		}
	}
	if len(f.runner.ran) != before {
		t.Errorf("%d charts ran with values they can't take", len(f.runner.ran)-before)
	}
}

func TestADocumentKeepsTheAppItWasMadeWith(t *testing.T) {
	f := newFixture(t)
	ada := f.as(t, "ada", auth.RoleEditor)
	folder := f.myFolder(t, ada)
	byApp := f.create(t, auth.WithApp(ada, "Claude"), folder, &glintv1.DocumentInput{Name: "Why refunds rose"})
	byHand := f.create(t, ada, folder, &glintv1.DocumentInput{Name: "Notes"})
	got, err := f.get(ada, byApp.Id)
	if err != nil {
		t.Fatal(err)
	}
	if byApp.CreatedWith != "Claude" || got.CreatedWith != "Claude" || got.CreatedBy != "ada" || byHand.CreatedWith != "" {
		t.Errorf("made with %q, read back as %q by %q; by hand %q", byApp.CreatedWith, got.CreatedWith, got.CreatedBy, byHand.CreatedWith)
	}

	// Changing it later, by hand, doesn't change what made it.
	changed, err := f.update(ada, got, &glintv1.DocumentInput{Name: "Why refunds rose in December"})
	if err != nil || changed.CreatedWith != "Claude" {
		t.Errorf("after a change it was made with %q, %v", changed.GetCreatedWith(), err)
	}
}

func TestAnAppIsShownADocumentChart(t *testing.T) {
	f := newFixture(t)
	ada := f.as(t, "ada", auth.RoleAdmin)
	ben := f.as(t, "ben", auth.RoleEditor)
	shop := f.connection(t, "Shop")
	refunds := chart("Refunds by city", shop)
	refunds.FixedValues = []*glintv1.DashboardFilterValue{{FilterId: textFilter, Value: paid()}}
	d := f.create(t, ada, f.myFolder(t, ada), &glintv1.DocumentInput{Name: "Why refunds rose", Blocks: []*glintv1.DocumentBlock{row(refunds)}})
	chartID := d.Blocks[0].GetRow().Figures[0].GetChart().Id
	show := func(ctx context.Context, req *glintv1.ShowDocumentChartRequest) (*glintv1.ShowDocumentChartResponse, error) {
		res, err := f.ShowDocumentChart(ctx, connect.NewRequest(req))
		if err != nil {
			return nil, err
		}
		return res.Msg, nil
	}

	// It's drawn from the document's own SQL and fixed values, with a link to the document.
	res, err := show(ada, &glintv1.ShowDocumentChartRequest{DocumentId: d.Id, ChartId: chartID})
	if err != nil {
		t.Fatal(err)
	}
	shown := res.GetChart()
	if shown.GetName() != "Refunds by city" || !strings.Contains(shown.Config, `"type": "pie"`) || shown.Result == nil || shown.Url != "https://glint.example.com/documents/"+d.Id {
		t.Errorf("shown %v", res)
	}
	if last := f.runner.ran[len(f.runner.ran)-1]; last.sql != refundsSQL || len(last.values) != 1 || last.values[0].Name != "Status" {
		t.Errorf("ran %q with %v", last.sql, last.values)
	}

	// Other values replace the fixed ones, as when running it.
	if _, err := show(ada, &glintv1.ShowDocumentChartRequest{DocumentId: d.Id, ChartId: chartID, NoFixedValues: true}); err != nil {
		t.Fatal(err)
	}
	if last := f.runner.ran[len(f.runner.ran)-1]; len(last.values) != 0 {
		t.Errorf("with no values it ran with %v", last.values)
	}
	bad := []*glintv1.DashboardFilterValue{{FilterId: dateFilter, Value: paid()}}
	if res, err := show(ada, &glintv1.ShowDocumentChartRequest{DocumentId: d.Id, ChartId: chartID, ChartFilters: bad}); err != nil || !strings.Contains(res.GetError().GetMessage(), "another kind of value") {
		t.Errorf("a value of the wrong kind gave %v, %v", res, err)
	}

	before := len(f.runner.ran)
	if _, err := show(ben, &glintv1.ShowDocumentChartRequest{DocumentId: d.Id, ChartId: chartID}); code(err) != connect.CodeNotFound {
		t.Errorf("someone who can't open the document got %v", err)
	}
	if len(f.runner.ran) != before {
		t.Error("a chart ran for someone who can't open its document")
	}
}

func TestTablesKeepTheirHeadersAndHowEachCellLinesUp(t *testing.T) {
	f := newFixture(t)
	ctx := f.as(t, "ada", auth.RoleAdmin)
	mine := f.myFolder(t, ctx)
	refunds := table(false, true,
		[]string{"York", "**12**|right", "after the flood|center"},
		[]string{"Leeds", "7|right", ""},
	)
	d := f.create(t, ctx, mine, &glintv1.DocumentInput{Name: "Refunds by city", Blocks: []*glintv1.DocumentBlock{text("Where they rose."), refunds}})
	got, err := f.get(ctx, d.Id)
	if err != nil {
		t.Fatal(err)
	}
	kept := got.Blocks[1].GetTable()
	if kept == nil || kept.HeaderRow || !kept.HeaderColumn || len(kept.Rows) != 2 || len(kept.Rows[0].Cells) != 3 ||
		kept.Rows[0].Cells[1].Markdown != "**12**" || kept.Rows[0].Cells[1].Align != glintv1.TableAlign_TABLE_ALIGN_RIGHT ||
		kept.Rows[0].Cells[2].Align != glintv1.TableAlign_TABLE_ALIGN_CENTER || kept.Rows[1].Cells[0].Align != glintv1.TableAlign_TABLE_ALIGN_UNSPECIFIED ||
		kept.Rows[1].Cells[2].Markdown != "" {
		t.Errorf("read back %v", got.Blocks[1])
	}

	// Saved again, it keeps its id, and a header row can be turned on beside the column.
	kept.HeaderRow = true
	updated, err := f.update(ctx, got, &glintv1.DocumentInput{Name: got.Name, Blocks: got.Blocks})
	if err != nil {
		t.Fatal(err)
	}
	if updated.Blocks[1].Id != got.Blocks[1].Id || !updated.Blocks[1].GetTable().HeaderRow || !updated.Blocks[1].GetTable().HeaderColumn {
		t.Errorf("after saving again %v", updated.Blocks[1])
	}

	// Search finds a document by what's in its tables, and shows the row that matched.
	found, err := f.search.Search(ctx, connect.NewRequest(&glintv1.SearchRequest{Query: "flood"}))
	if err != nil {
		t.Fatal(err)
	}
	if len(found.Msg.Results) != 1 || found.Msg.Results[0].TextMatch != "York · 12 · after the flood" {
		t.Errorf("searching a table found %v", found.Msg.Results)
	}

	save := func(blocks ...*glintv1.DocumentBlock) error {
		_, err := f.CreateDocument(ctx, connect.NewRequest(&glintv1.CreateDocumentRequest{FolderId: mine, Input: &glintv1.DocumentInput{Name: "Notes", Blocks: blocks}}))
		return err
	}
	wide := make([]string, 21)
	tall := make([][]string, 101)
	for i := range tall {
		tall[i] = []string{"a"}
	}
	badAlign := table(false, false, []string{"a"})
	badAlign.GetTable().Rows[0].Cells[0].Align = 9
	for name, block := range map[string]*glintv1.DocumentBlock{
		"no rows":                     table(true, false),
		"a row with no cells":         table(true, false, []string{}),
		"rows of different lengths":   table(true, false, []string{"a", "b"}, []string{"c"}),
		"21 columns":                  table(true, false, wide),
		"101 rows":                    table(true, false, tall...),
		"a cell of two lines":         table(true, false, []string{"one\ntwo"}),
		"a cell over 2,000":           table(true, false, []string{strings.Repeat("a", 2_001)}),
		"an alignment Glint has none": badAlign,
	} {
		if err := save(block); code(err) != connect.CodeInvalidArgument {
			t.Errorf("a table with %s gave %v", name, err)
		}
	}
	// Its text counts toward the document's.
	full := table(false, false, slices.Repeat([]string{strings.Repeat("a", 2_000)}, 20))
	if err := save(text(strings.Repeat("b", 20_000)), text(strings.Repeat("b", 20_000)), text(strings.Repeat("b", 20_000)), full, text("c")); code(err) != connect.CodeInvalidArgument {
		t.Errorf("100,001 characters gave %v", err)
	}
}
