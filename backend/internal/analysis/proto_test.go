package analysis

import (
	"bytes"
	"encoding/json"
	"maps"
	"os"
	"regexp"
	"slices"
	"strings"
	"testing"
)

// codes reads the names of an enum's values from the Rust code, as it writes them.
func codes(t *testing.T, file, enum string) []string {
	t.Helper()
	source, err := os.ReadFile("../../../analysis/src/" + file)
	if err != nil {
		t.Fatal(err)
	}
	_, body, found := strings.Cut(string(source), "pub enum "+enum+" {\n")
	body, _, closed := strings.Cut(body, "\n}")
	if !found || !closed {
		t.Fatalf("no enum %s in %s", enum, file)
	}
	var out []string
	for _, m := range regexp.MustCompile(`(?m)^    ([A-Z])(\w*)`).FindAllStringSubmatch(body, -1) {
		out = append(out, strings.ToLower(m[1])+m[2])
	}
	return out
}

func TestTheAPIHasANameForEveryCode(t *testing.T) {
	check := func(name string, got []string, want ...string) {
		t.Helper()
		slices.Sort(got)
		slices.Sort(want)
		if !slices.Equal(got, want) {
			t.Errorf("%s: the API has %v, and the analysis %v", name, got, want)
		}
	}
	check("reasons", slices.Collect(maps.Keys(reasons)), codes(t, "request.rs", "Problem")...)
	check("notes", slices.Collect(maps.Keys(noteKinds)), codes(t, "analysis.rs", "Note")...)
	check("axes", slices.Collect(maps.Keys(axes)), codes(t, "request.rs", "Axis")...)
	check("slopes", slices.Collect(maps.Keys(slopes)), codes(t, "analysis.rs", "Per")...)
}

func TestAnalysisHasEveryField(t *testing.T) {
	text, err := os.ReadFile("testdata/examples.json")
	if err != nil {
		t.Fatal(err)
	}
	var all []struct {
		Name            string
		Request, Answer json.RawMessage
	}
	if err := json.Unmarshal(text, &all); err != nil {
		t.Fatal(err)
	}
	for _, e := range all {
		reader := json.NewDecoder(bytes.NewReader(e.Answer))
		reader.DisallowUnknownFields()
		var answer Analysis
		if err := reader.Decode(&answer); err != nil {
			t.Errorf("%s: %v", e.Name, err)
		}
	}
}

func TestErrorsNeverQuoteTheData(t *testing.T) {
	// Valid JSON that isn't a request: the analysis quotes what it can't read.
	request, err := json.Marshal(map[string]any{"config": map[string]any{}, "columns": []any{}, "rows": "secret-value"})
	if err != nil {
		t.Fatal(err)
	}
	answer, err := run(t.Context(), request)
	if err != nil || !strings.Contains(string(answer), "secret-value") {
		t.Fatalf("got %s, %v", answer, err)
	}
	if _, err := read(answer); err == nil || strings.Contains(err.Error(), "secret-value") {
		t.Errorf("got %v", err)
	}
}
