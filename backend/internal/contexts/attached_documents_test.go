package contexts_test

import (
	"bytes"
	"context"
	"image"
	"image/png"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"
	"github.com/google/uuid"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/access"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/charts"
	"github.com/falsaffa/glint/backend/internal/documents"
	"github.com/falsaffa/glint/backend/internal/images"
	"github.com/falsaffa/glint/backend/internal/images/imagestest"
)

func (f *fixture) openDocuments() *documents.Store { return f.Documents.(*documents.Store) }

// withImages gives the fixture a bucket of its own.
func (f *fixture) withImages() {
	f.t.Helper()
	f.Images = images.New(f.pool, imagestest.Bucket(f.t), func(context.Context) (bool, error) { return true, nil })
}

// upload uploads an image to a document, or for an entry if there's none.
func (f *fixture) upload(ctx context.Context, documentID, name string) string {
	f.t.Helper()
	var b bytes.Buffer
	if err := png.Encode(&b, image.NewNRGBA(image.Rect(0, 0, 40, 30))); err != nil {
		f.t.Fatal(err)
	}
	img, err := f.Images.Upload(ctx, documentID, name, &b, -1)
	if err != nil {
		f.t.Fatal(err)
	}
	return img.ID
}

// loads says whether someone can load an image.
func (f *fixture) loads(ctx context.Context, id string) bool {
	rec := httptest.NewRecorder()
	f.Images.Handler().ServeHTTP(rec, httptest.NewRequestWithContext(ctx, http.MethodGet, "/images/"+id, nil))
	return rec.Code == http.StatusOK
}

// clean deletes the images that nothing has, as if they were all old.
func (f *fixture) clean() {
	f.t.Helper()
	if _, err := f.Images.MarkUnsaved(f.t.Context(), time.Now().Add(time.Minute)); err != nil {
		f.t.Fatal(err)
	}
	if _, err := f.Images.DeleteMarked(f.t.Context()); err != nil {
		f.t.Fatal(err)
	}
}

func (f *fixture) saveDocument(ctx context.Context, name string, blocks ...documents.Block) documents.Document {
	f.t.Helper()
	d, err := f.openDocuments().Create(ctx, auth.CurrentUser(ctx).ID, f.myFolder(ctx), "", documents.Input{Name: name, Description: "About " + name, Blocks: blocks})
	if err != nil {
		f.t.Fatal(err)
	}
	return d
}

func textBlock(markdown string) documents.Block {
	return documents.Block{Kind: documents.TextBlock, Markdown: markdown}
}

func linkTo(kind, id string, values ...documents.FixedValue) documents.Block {
	return documents.Block{Kind: documents.LinkBlock, Link: documents.Link{Kind: kind, TargetID: id, FixedValues: values}}
}

func rowOf(figures ...documents.Figure) documents.Block {
	return documents.Block{Kind: documents.RowBlock, Row: documents.Row{Height: 400, Split: 6, Figures: figures}}
}

func figure(title, connectionID, sql string) documents.Figure {
	return documents.Figure{Chart: &documents.Chart{Title: title, Caption: "About **" + title + "**", ConnectionID: connectionID, SQL: sql, Config: tableConfig}}
}

func copyDocument(id string) *glintv1.ContextAttachment {
	return &glintv1.ContextAttachment{Content: &glintv1.ContextAttachment_CopyDocumentId{CopyDocumentId: id}}
}

func changedDocument(a *glintv1.ContextAttachment, blocks []*glintv1.DocumentBlock) *glintv1.ContextAttachment {
	return &glintv1.ContextAttachment{
		Id: a.Id, Name: a.Name, Description: a.Description,
		Content: &glintv1.ContextAttachment_Document{Document: &glintv1.AttachedDocument{Blocks: blocks}},
	}
}

// chartsOf are the charts in a document, as the API writes them.
func chartsOf(a *glintv1.ContextAttachment) (out []*glintv1.DocumentChart) {
	for _, b := range a.GetDocument().GetBlocks() {
		for _, fig := range b.GetRow().GetFigures() {
			if fig.GetChart() != nil {
				out = append(out, fig.GetChart())
			}
		}
	}
	return out
}

func imagesOf(a *glintv1.ContextAttachment) (out []*glintv1.DocumentImage) {
	for _, b := range a.GetDocument().GetBlocks() {
		for _, fig := range b.GetRow().GetFigures() {
			if fig.GetImage() != nil {
				out = append(out, fig.GetImage())
			}
		}
	}
	return out
}

func TestAttachingADocument(t *testing.T) {
	f := newFixture(t)
	table := documents.Block{Kind: documents.TableBlock, Table: documents.Table{HeaderRow: true, Rows: []documents.TableRow{
		{Cells: []documents.TableCell{{Markdown: "City"}, {Markdown: "Refunds", Align: documents.AlignRight}}},
	}}}
	d := f.saveDocument(f.ada, "Why refunds rose", textBlock("# What happened"), table,
		rowOf(figure("Refunds", f.production, "SELECT id FROM orders"), figure("Companies", f.warehouse, "SELECT id FROM companies")))
	in := word("ARR")
	in.Attachments = []*glintv1.ContextAttachment{copyDocument(d.ID)}
	e := f.mustCreate(in)
	a := e.Entry.Attachments[0]
	if o := a.Outline; a.Name != "Why refunds rose" || a.Description != "About Why refunds rose" || o.Kind != glintv1.AttachmentKind_ATTACHMENT_KIND_DOCUMENT ||
		!slices.Equal(o.Charts, []string{"Refunds", "Companies"}) || !slices.Equal(o.ConnectionIds, []string{f.production, f.warehouse}) {
		t.Errorf("got %v", a)
	}

	// Changing the original, or deleting it, changes nothing in the entry.
	ada := auth.CurrentUser(f.ada).ID
	if _, err := f.openDocuments().Update(f.ada, ada, d.ID, d.Version, false, documents.Input{Name: "Other", Blocks: []documents.Block{textBlock("Other")}}); err != nil {
		t.Fatal(err)
	}
	if err := f.openDocuments().Delete(f.ada, ada, d.ID); err != nil {
		t.Fatal(err)
	}
	opened := f.open(f.ada, e.Id, a.Id)
	blocks := opened.GetDocument().Blocks
	if len(blocks) != 3 || blocks[0].GetText().GetMarkdown() != "# What happened" || !blocks[1].GetTable().GetHeaderRow() ||
		blocks[1].GetTable().Rows[0].Cells[1].Align != glintv1.TableAlign_TABLE_ALIGN_RIGHT || blocks[2].GetRow().GetHeight() != 400 {
		t.Fatalf("got %v", blocks)
	}
	if list := chartsOf(opened); len(list) != 2 || list[0].Title != "Refunds" || list[0].Query != "SELECT id FROM orders" || list[0].Caption != "About **Refunds**" || !list[0].CanQuery {
		t.Errorf("got %v", list)
	}

	// Sending it back as it is doesn't count as a change.
	same, err := f.update(e, 1, func(in *glintv1.ContextInput) { in.Attachments[0] = opened })
	if err != nil || !proto.Equal(same.Entry, e.Entry) {
		t.Errorf("got %v, %v, want %v", same, err, e)
	}

	// It changes only in the entry: its text, a chart, and a new one.
	blocks[0].GetText().Markdown = "# What we learned"
	chartsOf(opened)[0].Query = "SELECT cents FROM orders"
	blocks = append(blocks, &glintv1.DocumentBlock{Content: &glintv1.DocumentBlock_Row{Row: &glintv1.FigureRow{Height: 360, Split: 6, Figures: []*glintv1.Figure{
		{Content: &glintv1.Figure_Chart{Chart: &glintv1.DocumentChart{Title: "New", ConnectionId: f.production, Query: "SELECT 1 AS one", Config: tableConfig}}},
	}}}})
	next, err := f.update(same, same.Version, func(in *glintv1.ContextInput) { in.Attachments[0] = changedDocument(opened, blocks) })
	if err != nil {
		t.Fatal(err)
	}
	if o := next.Entry.Attachments[0].Outline; o.Fingerprint == a.Outline.Fingerprint || !slices.Equal(o.Charts, []string{"Refunds", "Companies", "New"}) {
		t.Errorf("got %v", o)
	}
	now := f.open(f.ada, e.Id, a.Id)
	if list := chartsOf(now); now.GetDocument().Blocks[0].GetText().Markdown != "# What we learned" || list[0].Query != "SELECT cents FROM orders" || list[2].Id == "" ||
		now.GetDocument().Blocks[3].Id == "" {
		t.Errorf("got %v", now)
	}
	if n, err := f.openCharts().Count(f.ada, f.warehouse); err != nil || n != 1 {
		t.Errorf("%d charts use the connection, %v. Want the one in the entry", n, err)
	}
}

func TestADocumentsLinksInAnEntry(t *testing.T) {
	f := newFixture(t)
	found, err := f.Connections.FindFilters(f.ada, connect.NewRequest(&glintv1.FindFiltersRequest{ConnectionId: f.production, Query: salesSQL}))
	if err != nil {
		t.Fatal(err)
	}
	filter := charts.Filter{ID: uuid.NewString(), Name: "Paid", Targets: []string{found.Msg.Targets[0].Target}}
	ada := auth.CurrentUser(f.ada)
	sales, err := f.openCharts().Create(f.ada, ada.ID, f.myFolder(f.ada), charts.Input{
		Name: "Sales", ConnectionID: f.production, SQL: salesSQL, Config: salesConfig, Filters: []charts.Filter{filter},
	})
	if err != nil {
		t.Fatal(err)
	}
	board := f.saveDashboard(f.ada, "Overview", f.production)
	value, err := protojson.Marshal(&glintv1.FilterValue{Value: &glintv1.FilterValue_Any{Any: &glintv1.AnyValue{}}})
	if err != nil {
		t.Fatal(err)
	}
	chartCard := linkTo(documents.LinkChart, sales.ID, documents.FixedValue{FilterID: filter.ID, Value: value})
	chartCard.Link.Caption = "Paid orders **only**."
	boardCard := linkTo(documents.LinkDashboard, board.ID)
	boardCard.Link.Caption = "For the whole year."
	d := f.saveDocument(f.ada, "Links", chartCard, boardCard)
	in := word("ARR")
	in.Attachments = []*glintv1.ContextAttachment{copyDocument(d.ID)}
	e := f.mustCreate(in)
	id := e.Entry.Attachments[0].Id

	// The chart that the document linked to is one of the copy's own, with its values.
	if _, err := f.openCharts().Update(f.ada, ada.ID, sales.ID, sales.Version, charts.Input{Name: "Other", ConnectionID: f.production, SQL: "SELECT 2", Config: tableConfig}); err != nil {
		t.Fatal(err)
	}
	a := f.open(f.ada, e.Id, id)
	if list := chartsOf(a); len(list) != 1 || list[0].Title != "Sales" || list[0].Query != salesSQL || len(list[0].Filters) != 1 || len(list[0].FixedValues) != 1 {
		t.Fatalf("got %v", list)
	}
	// Each keeps the caption the document gave it.
	if got := chartsOf(a)[0].Caption; got != "Paid orders **only**." {
		t.Errorf("the chart's caption is %q", got)
	}
	if got := a.GetDocument().Blocks[1].GetLink().Caption; got != "For the whole year." {
		t.Errorf("the card's caption is %q", got)
	}
	// A card to a dashboard is still only that. Whoever can't open it isn't told its name.
	link := func(ctx context.Context) *glintv1.LinkTarget {
		return f.open(ctx, e.Id, id).GetDocument().Blocks[1].GetLink().GetTarget()
	}
	if got := link(f.ada); got.State != glintv1.LinkState_LINK_STATE_OPEN || got.Name != "Overview" {
		t.Errorf("Ada got %v", got)
	}
	if got := link(f.ben); got.State != glintv1.LinkState_LINK_STATE_NO_ACCESS || got.Name != "" {
		t.Errorf("Ben got %v", got)
	}
	// So nothing in it can be linked to a saved chart later either.
	blocks := append(a.GetDocument().Blocks, &glintv1.DocumentBlock{Content: &glintv1.DocumentBlock_Link{Link: &glintv1.LinkCard{Kind: glintv1.LinkKind_LINK_KIND_CHART, TargetId: sales.ID}}})
	_, err = f.update(e, 1, func(in *glintv1.ContextInput) { in.Attachments[0] = changedDocument(a, blocks) })
	wantCode(t, err, connect.CodeInvalidArgument, "Add a copy of the chart")
	// The card stays when its dashboard is deleted, and can be saved again.
	if err := f.openDashboards().Delete(f.ada, ada.ID, board.ID); err != nil {
		t.Fatal(err)
	}
	if got := link(f.ada); got.State != glintv1.LinkState_LINK_STATE_DELETED {
		t.Errorf("Ada got %v", got)
	}
	if _, err := f.update(e, 1, func(in *glintv1.ContextInput) { in.Attachments[0] = f.open(f.ada, e.Id, id) }); err != nil {
		t.Error(err)
	}

	// Someone who can't open a linked chart can't attach the document.
	private := f.saveChart(f.ada, "Private", f.production, "SELECT 1")
	shared := f.saveDocument(f.ada, "Shared", linkTo(documents.LinkChart, private.ID))
	if err := f.openDocuments().Share(f.ada, shared.ID, []access.Grant{{Principal: access.Principal{UserID: auth.CurrentUser(f.ben).ID}, Level: access.Viewer}}); err != nil {
		t.Fatal(err)
	}
	own := word("Own")
	own.Attachments = []*glintv1.ContextAttachment{copyDocument(shared.ID)}
	_, err = f.save(f.ben, &glintv1.SaveContextRequest{Input: own})
	wantCode(t, err, connect.CodePermissionDenied, "a saved chart that you can't open")
	// One that was deleted leaves nothing to copy.
	if err := f.openCharts().Delete(f.ada, ada.ID, private.ID); err != nil {
		t.Fatal(err)
	}
	saved := f.mustSave(f.ben, own)
	if got := f.open(f.ben, saved.Id, saved.Entry.Attachments[0].Id).GetDocument().Blocks; len(got) != 0 {
		t.Errorf("got %v", got)
	}
}

func TestAnAttachedDocumentsSQLIsForThoseWhoCanQuery(t *testing.T) {
	f := newFixture(t)
	d := f.saveDocument(f.ada, "Why", textBlock("The answer"), rowOf(figure("Orders", f.production, "SELECT id FROM orders"), figure("Secret", f.warehouse, "SELECT id FROM companies")))
	in := word("ARR")
	in.Attachments = []*glintv1.ContextAttachment{copyDocument(d.ID)}
	e := f.mustCreate(in)
	id := e.Entry.Attachments[0].Id
	a := f.open(f.ben, e.Id, id)
	list := chartsOf(a)
	if a.GetDocument().Blocks[0].GetText().Markdown != "The answer" || list[0].Query == "" || list[1].Query != "" || list[1].Config != "" || list[1].Title != "Secret" || list[1].Caption == "" || list[1].CanQuery {
		t.Errorf("Ben got %v", a)
	}
	// Ben changes the words. The chart he can't see stays, even if he sends another.
	a.GetDocument().Blocks[0].GetText().Markdown = "Ben's answer"
	list[1].Caption, list[1].ConnectionId, list[1].Query, list[1].Config = "His caption", f.production, "SELECT 1", tableConfig
	sug := f.mustSuggest(f.ben, changed(f.get(f.ben, e.Id), func(in *glintv1.ContextInput) { in.Attachments[0] = changedDocument(a, a.GetDocument().Blocks) }))
	if _, err := f.approve(sug, 1, nil); err != nil {
		t.Fatal(err)
	}
	now := f.open(f.ada, e.Id, id)
	if c := chartsOf(now)[1]; now.GetDocument().Blocks[0].GetText().Markdown != "Ben's answer" || c.Caption != "His caption" || c.ConnectionId != f.warehouse || c.Query != "SELECT id FROM companies" {
		t.Errorf("got %v", now)
	}

	benOwn := f.saveDocument(f.ben, "Ben's", rowOf(figure("Orders", f.production, "SELECT 1"), figure("Other", f.warehouse, "SELECT 1")))
	own := word("Own")
	for _, tt := range []struct {
		a    *glintv1.ContextAttachment
		code connect.Code
		says string
	}{
		{copyDocument(benOwn.ID), connect.CodePermissionDenied, "“Other”"},
		{copyDocument(d.ID), connect.CodeNotFound, "can't open it"},
		{copyDocument("why"), connect.CodeNotFound, "can't open it"},
	} {
		own.Attachments = []*glintv1.ContextAttachment{tt.a}
		_, err := f.save(f.ben, &glintv1.SaveContextRequest{Input: own})
		wantCode(t, err, tt.code, tt.says)
	}
}

func TestImagesInAnAttachedDocument(t *testing.T) {
	f := newFixture(t)
	f.withImages()
	d := f.saveDocument(f.ada, "Screens", textBlock("Look"))
	original := f.upload(f.ada, d.ID, "refunds by city.png")
	ada := auth.CurrentUser(f.ada).ID
	picture := documents.Figure{Image: &documents.Image{ID: original, Description: "Refunds by city", Caption: "Leeds"}}
	d, err := f.openDocuments().Update(f.ada, ada, d.ID, d.Version, false, documents.Input{Name: d.Name, Blocks: []documents.Block{rowOf(picture)}})
	if err != nil {
		t.Fatal(err)
	}
	in := word("ARR")
	in.Attachments = []*glintv1.ContextAttachment{copyDocument(d.ID)}
	e := f.mustCreate(in)
	id := e.Entry.Attachments[0].Id
	a := f.open(f.ada, e.Id, id)
	list := imagesOf(a)
	if len(list) != 1 || list[0].Id == original || list[0].Description != "Refunds by city" || list[0].Caption != "Leeds" || list[0].Width != 40 || list[0].Height != 30 || list[0].Size == 0 {
		t.Fatalf("got %v", list)
	}
	copied := list[0].Id

	// The copy outlives the document. The entry is for everyone, so its images are too.
	if f.loads(f.ben, original) {
		t.Error("Ben can load an image in Ada's own document")
	}
	if err := f.openDocuments().Delete(f.ada, ada, d.ID); err != nil {
		t.Fatal(err)
	}
	f.clean()
	if f.loads(f.ada, original) || !f.loads(f.ada, copied) || !f.loads(f.ben, copied) || !f.loads(f.vera, copied) {
		t.Error("the entry's image isn't there for everyone")
	}
	if f.loads(context.Background(), copied) {
		t.Error("it loads for someone who isn't signed in")
	}

	// Ben suggests another. Until it's approved, it's only for him and the admins.
	added := f.upload(f.ben, "", "new.png")
	if !f.loads(f.ben, added) || f.loads(f.ada, added) {
		t.Error("what Ben uploads isn't only his")
	}
	image := func(id string) *glintv1.DocumentBlock {
		return &glintv1.DocumentBlock{Content: &glintv1.DocumentBlock_Row{Row: &glintv1.FigureRow{Height: 360, Split: 6, Figures: []*glintv1.Figure{
			{Content: &glintv1.Figure_Image{Image: &glintv1.DocumentImage{Id: id, Description: "New"}}},
		}}}}
	}
	sug := f.mustSuggest(f.ben, changed(f.get(f.ben, e.Id), func(in *glintv1.ContextInput) {
		in.Attachments[0] = changedDocument(a, append(a.GetDocument().Blocks, image(added)))
	}))
	f.clean()
	if !f.loads(f.ada, added) || f.loads(f.vera, added) {
		t.Error("the suggestion's image isn't only for Ben and the admins")
	}
	if _, err := f.approve(sug, 1, nil); err != nil {
		t.Fatal(err)
	}
	if list := imagesOf(f.open(f.vera, e.Id, id)); len(list) != 2 || list[0].Id != copied || list[1].Id != added || !f.loads(f.vera, added) {
		t.Errorf("got %v", list)
	}

	// One that's taken out stays for the entry's history, and goes with the entry.
	now := f.get(f.ada, e.Id)
	if _, err := f.update(now, now.Version, func(in *glintv1.ContextInput) { in.Attachments = nil }); err != nil {
		t.Fatal(err)
	}
	f.clean()
	if !f.loads(f.ada, copied) {
		t.Error("an earlier version lost its image")
	}
	// Someone's own document gets a copy of it, rather than the entry's.
	ids, err := f.Images.Copy(f.vera, "", []string{copied})
	if err != nil || ids[0] == copied {
		t.Errorf("got %v, %v", ids, err)
	}
	if err := f.archive(f.ada, e.Id); err != nil {
		t.Fatal(err)
	}
	if _, err := f.DeleteContext(f.ada, connect.NewRequest(&glintv1.DeleteContextRequest{Id: e.Id})); err != nil {
		t.Fatal(err)
	}
	f.clean()
	if f.loads(f.ada, copied) || f.loads(f.ben, added) {
		t.Error("a deleted entry's images are still there")
	}
}

func TestImagesInSomeonesOwnEntry(t *testing.T) {
	f := newFixture(t)
	f.withImages()
	id := f.upload(f.ben, "", "mine.png")
	document := func(ids ...string) *glintv1.ContextInput {
		row := &glintv1.FigureRow{Height: 360, Split: 6}
		for _, id := range ids {
			row.Figures = append(row.Figures, &glintv1.Figure{Content: &glintv1.Figure_Image{Image: &glintv1.DocumentImage{Id: id}}})
		}
		in := word("Mine")
		in.Attachments = []*glintv1.ContextAttachment{changedDocument(&glintv1.ContextAttachment{Name: "Screens"}, []*glintv1.DocumentBlock{{Content: &glintv1.DocumentBlock_Row{Row: row}}})}
		return in
	}
	saved := f.mustSave(f.ben, document(id, id))
	list := imagesOf(f.open(f.ben, saved.Id, saved.Entry.Attachments[0].Id))
	if len(list) != 2 || list[0].Id == list[1].Id || !list[0].NamedByFile && list[0].Description != "" {
		t.Errorf("an image that's there twice should have a copy: got %v", list)
	}
	if !f.loads(f.ben, id) || f.loads(f.vera, id) || !f.loads(f.ada, id) {
		t.Error("someone's own image is for them and the admins")
	}
	// Vera can't take it into an entry of her own, nor something that isn't there.
	for _, other := range []string{id, uuid.NewString()} {
		_, err := f.save(f.vera, &glintv1.SaveContextRequest{Input: document(other)})
		wantCode(t, err, connect.CodeNotFound, "image isn't there")
	}
	// Without a bucket, there's nowhere to copy images to, and it says so.
	f.Images = images.New(f.pool, nil, nil)
	_, err := f.save(f.ada, &glintv1.SaveContextRequest{Input: document(id)})
	wantCode(t, err, connect.CodeFailedPrecondition, "image bucket")
	if strings.Contains(err.Error(), "internal") {
		t.Error(err)
	}
}
