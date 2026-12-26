package mcpserver

import (
	"net/http"
	"strings"
	"testing"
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
