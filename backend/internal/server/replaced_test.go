package server

import (
	"testing"

	"google.golang.org/protobuf/reflect/protoreflect"
	"google.golang.org/protobuf/reflect/protoregistry"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
)

// The tests below use deprecated fields on purpose: they're what older
// clients send and read.

func TestOldFieldsReachHandlersAsNewOnes(t *testing.T) {
	//lint:ignore SA1019 an older client sends sql
	old := &glintv1.RunQueryRequest{ConnectionId: "c", Sql: "SELECT 1"}
	replace(old.ProtoReflect(), toNew)
	//lint:ignore SA1019 the handler must not see it
	if old.Query != "SELECT 1" || old.Sql != "" {
		t.Errorf("got %v", old)
	}

	//lint:ignore SA1019 a client that sends both
	both := &glintv1.RunQueryRequest{Query: "SELECT 2", Sql: "SELECT 1"}
	replace(both.ProtoReflect(), toNew)
	//lint:ignore SA1019 query wins
	if both.Query != "SELECT 2" || both.Sql != "" {
		t.Errorf("got %v", both)
	}

	// Inside lists and other messages.
	update := &glintv1.UpdateDashboardRequest{Input: &glintv1.DashboardInput{Charts: []*glintv1.DashboardChart{
		{Title: "A", Sql: "SELECT 1"},
		{Title: "B", Query: "SELECT 2"},
	}}}
	replace(update.ProtoReflect(), toNew)
	if got := update.Input.Charts; got[0].Query != "SELECT 1" || got[1].Query != "SELECT 2" {
		t.Errorf("got %v", got)
	}
}

func TestAnswersHaveOldFieldsToo(t *testing.T) {
	res := &glintv1.GetChartResponse{Chart: &glintv1.Chart{Id: "c", Query: "SELECT 1"}}
	replace(res.ProtoReflect(), toOld)
	//lint:ignore SA1019 older clients read it
	if res.Chart.Sql != "SELECT 1" || res.Chart.Query != "SELECT 1" {
		t.Errorf("got %v", res.Chart)
	}

	// A query kept from someone, such as a Viewer, is kept from them in both.
	//lint:ignore SA1019 set as a handler never would, to see that it's cleared
	viewer := &glintv1.Chart{Id: "c", Sql: "SELECT secret"}
	replace(viewer.ProtoReflect(), toOld)
	//lint:ignore SA1019 older clients read it
	if viewer.Sql != "" {
		t.Errorf("got %v", viewer)
	}

	target := &glintv1.FindFiltersResponse{Targets: []*glintv1.FilterTarget{{Target: "t", WrittenQuery: "created_at >= '2026-01-01'"}}}
	replace(target.ProtoReflect(), toOld)
	//lint:ignore SA1019 older clients read it
	if target.Targets[0].WrittenSql != "created_at >= '2026-01-01'" {
		t.Errorf("got %v", target.Targets[0])
	}

	summary := &glintv1.ContextSummary{QueryConnectionIds: []string{"a", "b"}}
	replace(summary.ProtoReflect(), toOld)
	//lint:ignore SA1019 older clients read it
	if got := summary.SqlConnectionIds; len(got) != 2 || got[1] != "b" {
		t.Errorf("got %v", got)
	}
}

// Every replaced_by names a field of the same type, and each message of the
// API that holds one, at any depth, is walked.
func TestEveryReplacedFieldHasItsReplacement(t *testing.T) {
	pairs := 0
	protoregistry.GlobalFiles.RangeFilesByPackage("glint.v1", func(file protoreflect.FileDescriptor) bool {
		for i := range file.Messages().Len() {
			pairs += len(shapeOf(file.Messages().Get(i)).pairs)
		}
		return true
	})
	if pairs != 13 {
		t.Errorf("found %d replaced fields, want 13: update this test with the API", pairs)
	}
	// A chart in a document is four messages down from it.
	doc := &glintv1.GetDocumentResponse{Document: &glintv1.Document{Blocks: []*glintv1.DocumentBlock{
		{Content: &glintv1.DocumentBlock_Row{Row: &glintv1.FigureRow{Figures: []*glintv1.Figure{
			{Content: &glintv1.Figure_Chart{Chart: &glintv1.DocumentChart{Query: "SELECT 1"}}},
		}}}},
	}}}
	replace(doc.ProtoReflect(), toOld)
	//lint:ignore SA1019 older clients read it
	if got := doc.Document.Blocks[0].GetRow().Figures[0].GetChart().Sql; got != "SELECT 1" {
		t.Errorf("got %q", got)
	}
}
