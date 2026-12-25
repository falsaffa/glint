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

func TestAToolSaysWhatATimeGrainTakes(t *testing.T) {
	for _, name := range []string{"run_query", "run_chart", "show_chart", "analyze_chart", "run_dashboard_chart", "show_dashboard_chart", "create_dashboard"} {
		got := input(t, name)
		if !strings.Contains(got, `"grain":{`) || !strings.Contains(got, "Weeks start on Monday.") || !strings.Contains(got, `"GRAIN_UNIT_SECOND"`) {
			t.Errorf("%s doesn't take a time grain: %s", name, got)
		}
	}
}
