package mcpserver

import (
	"bytes"
	"encoding/json"
	"net/http"
	"os"
	"regexp"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/reflect/protodesc"
	"google.golang.org/protobuf/reflect/protoregistry"
	"google.golang.org/protobuf/types/descriptorpb"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/contexts"
)

// This is what keeps MCP in step with the product: adding a method to proto/
// fails here until someone decides what AI apps can do with it.
func TestEveryMethodIsAToolOrSaysWhyNot(t *testing.T) {
	docs, err := loadComments()
	if err != nil {
		t.Fatal(err)
	}
	names := map[string]bool{"get_chart_config_schema": true, filterValueTool: true}
	for _, method := range apiMethods() {
		access, _ := proto.GetExtension(method.Options(), glintv1.E_Mcp).(*glintv1.McpAccess)
		if access.GetHiddenBecause() == "" && access.GetEffect() == glintv1.McpEffect_MCP_EFFECT_UNSPECIFIED {
			t.Errorf("%s needs an mcp option in proto/, with its effect or why it's hidden", method.FullName())
		}
		if docs[method.FullName()] == "" {
			t.Errorf("%s needs a comment in proto/, which AI apps read", method.FullName())
		}
		if name := toolName(method); names[name] {
			t.Errorf("two tools are called %s", name)
		} else {
			names[name] = true
		}
	}
	if len(names) < 30 {
		t.Fatalf("found only %d methods", len(names))
	}
	if _, err := makeTools(http.NotFoundHandler()); err != nil {
		t.Error(err)
	}
}

func TestGeneratedCopiesAreUpToDate(t *testing.T) {
	published, err := os.ReadFile("../../../schemas/chart-config.v1.json")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(published, chartConfigSchema) {
		t.Error("chart-config.v1.json is out of date: run `make generate`")
	}

	var set descriptorpb.FileDescriptorSet
	if err := proto.Unmarshal(api, &set); err != nil {
		t.Fatal(err)
	}
	if want := protoregistry.GlobalFiles.NumFilesByPackage("glint.v1"); len(set.File) != want {
		t.Errorf("api.binpb has %d files, want %d: run `make generate`", len(set.File), want)
	}
	for _, f := range set.File {
		compiled, err := protoregistry.GlobalFiles.FindFileByPath(f.GetName())
		if err != nil {
			t.Fatal(err)
		}
		// The compiled one has neither comments nor buf's own notes.
		f.SourceCodeInfo = nil
		f.ProtoReflect().SetUnknown(nil)
		if !proto.Equal(f, protodesc.ToFileDescriptorProto(compiled)) {
			t.Errorf("%s in api.binpb is out of date: run `make generate`", f.GetName())
		}
	}
}

func TestToolDescriptions(t *testing.T) {
	tools, err := makeTools(http.NotFoundHandler())
	if err != nil {
		t.Fatal(err)
	}
	total, review := 0, 0
	for _, tool := range tools {
		text, err := toJSON(tool.definition)
		if err != nil {
			t.Fatal(err)
		}
		total += len(text)
		if tool.scope == scopeReview {
			review += len(text)
		}
		switch tool.definition.Name {
		case "sync_schema":
			if want := "Starts a sync in the background. Follow it with get_connection. For admins."; tool.definition.Description != want {
				t.Errorf("got %q, want %q", tool.definition.Description, want)
			}
		case "update_connection", "delete_connection", "test_connection", "sign_out",
			"set_folder_grants", "set_connection_grants", "set_content_grants", "update_user", "update_ai_settings", "create_invitation_link":
			t.Errorf("%s should be hidden", tool.definition.Name)
		}
	}
	docs, err := loadComments()
	if err != nil {
		t.Fatal(err)
	}
	for _, extra := range []*mcp.Tool{newFilterValues(docs).definition()} {
		text, err := toJSON(extra)
		if err != nil {
			t.Fatal(err)
		}
		total += len(text)
	}
	// AI apps read every tool before the conversation starts, whichever ones it
	// goes on to use, so the whole list has to stay small. Raise this only for
	// something that's worth that to every conversation.
	// Only admins can have those for reviewing context, and few of their apps do.
	t.Logf("%d tools in %d KB, %d KB of them to review context", len(tools), total>>10, review>>10)
	if total-review > 88<<10 || total > 92<<10 {
		t.Errorf("the tools take %d KB to describe, or %d KB with those to review context", (total-review)>>10, total>>10)
	}
}

func TestParseInput(t *testing.T) {
	charts, err := newChartConfigs()
	if err != nil {
		t.Fatal(err)
	}
	const table = `{"version":1,"type":"table"}`
	tests := map[string]struct {
		arguments string
		problem   string
	}{
		"config as an object":  {`{"folder_id":"f","input":{"name":"A","config":` + table + `}}`, ""},
		"config as text":       {`{"input":{"config":"{\"version\":1,\"type\":\"table\"}"}}`, ""},
		"misspelled field":     {`{"folder":"f"}`, "folder"},
		"unknown chart type":   {`{"input":{"config":{"version":1,"type":"radar"}}}`, "must be one of"},
		"invalid chart config": {`{"input":{"config":{"version":1,"type":"pie"}}}`, "isn't valid"},
		"raw ECharts options":  {`{"input":{"config":{"version":1,"type":"table","tooltip":{}}}}`, "isn't valid"},
		"config isn't JSON":    {`{"input":{"config":"pie"}}`, "must be a JSON object"},
		"not an object":        {`[]`, "must be a JSON object"},
	}
	for name, tt := range tests {
		t.Run(name, func(t *testing.T) {
			var in glintv1.CreateChartRequest
			err := parseInput(json.RawMessage(tt.arguments), &in, charts)
			if tt.problem != "" {
				if err == nil || !strings.Contains(err.Error(), tt.problem) {
					t.Fatalf("got %v, want %q", err, tt.problem)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if !json.Valid([]byte(in.Input.Config)) || !strings.Contains(in.Input.Config, "table") {
				t.Fatalf("got config %q", in.Input.Config)
			}
		})
	}

	// A dashboard's configs are nested in a list.
	var in glintv1.CreateDashboardRequest
	err = parseInput(json.RawMessage(`{"input":{"charts":[{"config":`+table+`},{"config":{"type":"pie"}}]}}`), &in, charts)
	if err == nil {
		t.Error("expected the second chart's config to be refused")
	}
}

func TestLongResultsSayWhatIsMissing(t *testing.T) {
	text := func(s string) *glintv1.ResultValue { return &glintv1.ResultValue{Text: &s} }
	result := &glintv1.QueryResult{Columns: []*glintv1.ResultColumn{{Name: "n", Type: "text"}}, Truncated: true}
	for range maxRows + 100 {
		result.Rows = append(result.Rows, &glintv1.ResultRow{Values: []*glintv1.ResultValue{text("x")}})
	}
	got := renderRows(result.ProtoReflect())
	note, _ := got["note"].(string)
	if rows := got["rows"].([][]*string); len(rows) != maxRows {
		t.Errorf("got %d rows", len(rows))
	}
	if !strings.Contains(note, "first 500 of 600 rows") || !strings.Contains(note, "stopped reading after 600") {
		t.Errorf("got note %q", note)
	}

	huge := &glintv1.QueryResult{Rows: []*glintv1.ResultRow{{Values: []*glintv1.ResultValue{text(strings.Repeat("x", maxRowBytes))}}}}
	if note, _ := renderRows(huge.ProtoReflect())["note"].(string); !strings.Contains(note, "first 0 of 1 rows") {
		t.Errorf("got note %q", note)
	}
}

func TestTotalsAreApart(t *testing.T) {
	row := func(texts ...string) *glintv1.ResultRow {
		out := &glintv1.ResultRow{}
		for _, s := range texts {
			out.Values = append(out.Values, &glintv1.ResultValue{Text: &s})
		}
		return out
	}
	result := &glintv1.QueryResult{
		Columns: []*glintv1.ResultColumn{{Name: "city", Type: "string"}, {Name: "n", Type: "uint64"}},
		Rows:    []*glintv1.ResultRow{row("Jeddah", "2"), row("Riyadh", "3")}, Totals: row("", "5"),
	}
	got := renderRows(result.ProtoReflect())
	if text, _ := toJSON(got); got["row_count"] != 2 || !strings.Contains(string(text), `"totals":["","5"]`) {
		t.Errorf("got %s", text)
	}
	shown := showChart(&glintv1.ShowChartResponse{Outcome: &glintv1.ShowChartResponse_Chart{Chart: &glintv1.ShownChart{Config: `{}`, Result: result}}})
	if data := shown.Meta[chartKey].(chartData); len(data.Rows) != 2 || len(data.Totals) != 2 || *data.Totals[1] != "5" {
		t.Errorf("got %+v", data)
	}
	result.Totals = nil
	if text, _ := toJSON(renderRows(result.ProtoReflect())); strings.Contains(string(text), "totals") {
		t.Errorf("got %s", text)
	}
}

func TestAShownChartIsNeverDrawnInPart(t *testing.T) {
	text := func(s string) *glintv1.ResultValue { return &glintv1.ResultValue{Text: &s} }
	show := func(rows, width int, analysis string) (string, chartData) {
		t.Helper()
		result := &glintv1.QueryResult{Columns: []*glintv1.ResultColumn{{Name: "n", Type: "text"}}}
		for range rows {
			result.Rows = append(result.Rows, &glintv1.ResultRow{Values: []*glintv1.ResultValue{text(strings.Repeat("x", width))}})
		}
		got := showChart(&glintv1.ShowChartResponse{Outcome: &glintv1.ShowChartResponse_Chart{Chart: &glintv1.ShownChart{
			Name: "A", Config: `{"version":1,"type":"table"}`, Result: result, Url: "https://glint.example/charts/a", Analysis: analysis,
		}}})
		if got.IsError {
			t.Fatalf("got an error: %v", got.Content)
		}
		return got.Content[0].(*mcp.TextContent).Text, got.Meta[chartKey].(chartData)
	}

	// The page gets every row, and the model a few.
	read, data := show(300, 10, `{"values":[]}`)
	if len(data.Rows) != 300 || data.Analysis == nil || !strings.Contains(read, "first 20 of 300 rows") || !strings.Contains(read, "the user now sees this chart") {
		t.Errorf("got %d rows, analysis %s, and %s", len(data.Rows), data.Analysis, read)
	}
	// The lines from Analyze give way to the rows.
	if _, data := show(300, 10, `"`+strings.Repeat("x", maxChartBytes)+`"`); len(data.Rows) != 300 || data.Analysis != nil {
		t.Errorf("got %d rows, and %d bytes of analysis", len(data.Rows), len(data.Analysis))
	}
	// Too many rows are all left out, and both the page and the model are told.
	read, data = show(3000, 100, "")
	if data.Rows != nil || data.RowCount != 3000 || !strings.Contains(read, "too much data to show here") || strings.Contains(read, "now sees") {
		t.Errorf("got %d of %d rows, and %s", len(data.Rows), data.RowCount, read)
	}
	if len(read) > shownRowBytes+2000 {
		t.Errorf("the model reads %d bytes", len(read))
	}
	if read, _ := show(0, 0, ""); !strings.Contains(read, "no rows") {
		t.Errorf("got %s", read)
	}

	failed := showChart(&glintv1.ShowChartResponse{Outcome: &glintv1.ShowChartResponse_Error{Error: &glintv1.QueryError{Message: "no such table"}}})
	if !failed.IsError || failed.Meta != nil {
		t.Errorf("got %+v", failed)
	}
}

// Every method that shows a chart has to return one.
func TestToolsWithAViewReturnAChart(t *testing.T) {
	count := 0
	for _, method := range apiMethods() {
		access, _ := proto.GetExtension(method.Options(), glintv1.E_Mcp).(*glintv1.McpAccess)
		if access.GetView() == glintv1.McpView_MCP_VIEW_UNSPECIFIED {
			continue
		}
		count++
		found := false
		for i := range method.Output().Fields().Len() {
			found = found || isShownChart(method.Output().Fields().Get(i))
		}
		if !found {
			t.Errorf("%s has a view, but doesn't return a ShownChart", method.FullName())
		}
	}
	if count == 0 {
		t.Error("no method shows a chart")
	}
}

// A filter's value is described once, by get_filter_value_schema, and the
// tools that take one point there.
func TestFilterValuesAreDescribedOnce(t *testing.T) {
	tools, err := makeTools(http.NotFoundHandler())
	if err != nil {
		t.Fatal(err)
	}
	for _, tool := range tools {
		if tool.definition.Name != "run_dashboard_chart" {
			continue
		}
		text, err := toJSON(tool.definition)
		if err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(text, "as get_filter_value_schema describes it") || strings.Contains(text, "TimeBound") {
			t.Errorf("run_dashboard_chart describes filter values as %s", text)
		}
	}
	docs, err := loadComments()
	if err != nil {
		t.Fatal(err)
	}
	result, err := newFilterValues(docs).call(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	text := result.Content[0].(*mcp.TextContent).Text
	for _, want := range []string{`"time"`, `"absolute"`, `"relative"`, `"text"`, `"number"`, `"boolean"`, `"any"`, "One end of a period."} {
		if !strings.Contains(text, want) {
			t.Errorf("the filter value schema has no %s", want)
		}
	}
}

// An app that can't read all of its instructions misses the last ones, which are
// about what it may change.
func TestInstructionsFit(t *testing.T) {
	if n := utf8.RuneCountInString(instructions + rememberInstructions + reviewInstructions); n > maxInstructions {
		t.Errorf("the instructions have %d characters, and Claude Code reads %d", n, maxInstructions)
	}
}

// The instructions and the guide name tools, which have to exist.
func TestInstructionsNameRealTools(t *testing.T) {
	tools, err := makeTools(http.NotFoundHandler())
	if err != nil {
		t.Fatal(err)
	}
	known := map[string]bool{"get_chart_config_schema": true, "get_filter_value_schema": true, "names_only": true}
	for _, tool := range tools {
		known[tool.definition.Name] = true
	}
	for _, name := range regexp.MustCompile(`[a-z]+_[a-z_]+`).FindAllString(instructions+rememberInstructions+reviewInstructions+contexts.Guide, -1) {
		if !known[name] {
			t.Errorf("%s isn't a tool", name)
		}
	}
}
