package mcpserver

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
)

// input is a tool's input schema, as the JSON that AI apps read.
func input(t *testing.T, name string) string {
	t.Helper()
	tools, err := makeTools(http.NotFoundHandler())
	if err != nil {
		t.Fatal(err)
	}
	for _, tool := range tools {
		if tool.definition.Name == name {
			text, err := toJSON(tool.definition.InputSchema)
			if err != nil {
				t.Fatal(err)
			}
			return string(text)
		}
	}
	t.Fatalf("there's no tool %s", name)
	return ""
}

// A tool says what a time grain takes, in its own schema or in the filter
// value schema that it points to.
func TestAToolSaysWhatATimeGrainTakes(t *testing.T) {
	takesGrain := func(text string) bool {
		return strings.Contains(text, `"grain":{`) && strings.Contains(text, "Weeks start on Monday.") && strings.Contains(text, `"GRAIN_UNIT_SECOND"`)
	}
	docs, err := loadComments()
	if err != nil {
		t.Fatal(err)
	}
	values, err := toJSON(newFilterValues(docs).schema)
	if err != nil {
		t.Fatal(err)
	}
	if !takesGrain(values) {
		t.Errorf("%s doesn't take a time grain: %s", filterValueTool, values)
	}
	for _, name := range []string{"run_query", "run_chart", "show_chart", "analyze_chart", "run_dashboard_chart", "show_dashboard_chart", "create_dashboard"} {
		got := input(t, name)
		if !takesGrain(got) && !strings.Contains(got, "as "+filterValueTool+" describes it") {
			t.Errorf("%s doesn't take a time grain: %s", name, got)
		}
	}
}

// What the server fills in isn't in what tools take, though an app that sends
// it back, as get_document gave it, isn't refused.
func TestToolsDontTakeWhatTheServerFills(t *testing.T) {
	text := input(t, "update_document")
	if strings.Contains(text, `"target":`) || strings.Contains(text, `"can_query":`) {
		t.Errorf("update_document takes what the server fills: %s", text)
	}
	if !strings.Contains(text, `"target_id":`) || !strings.Contains(text, `"fixed_values":`) {
		t.Errorf("update_document lost what it does take: %s", text)
	}
	charts, err := newChartConfigs()
	if err != nil {
		t.Fatal(err)
	}
	sent := `{"id":"d","version":1,"input":{"name":"A","blocks":[` +
		`{"link":{"kind":"LINK_KIND_DOCUMENT","target_id":"e","target":{"state":"LINK_STATE_OPEN","name":"B"}}},` +
		`{"row":{"figures":[{"chart":{"title":"C","can_query":true}}]}}]}}`
	var request glintv1.UpdateDocumentRequest
	if err := parseInput(json.RawMessage(sent), &request, charts); err != nil {
		t.Errorf("a document sent back as it was read is refused: %v", err)
	}
}
