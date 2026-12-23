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
	check("reasons", slices.Collect(maps.Keys(reasons)), append(codes(t, "request.rs", "Problem"), codes(t, "timeline.rs", "Limit")...)...)
	check("notes", slices.Collect(maps.Keys(noteKinds)), codes(t, "timeline.rs", "Note")...)
	check("steps", slices.Collect(maps.Keys(steps)), codes(t, "timeline.rs", "Step")...)
	check("directions", slices.Collect(maps.Keys(directions)), codes(t, "analysis.rs", "Direction")...)
	check("rate periods", slices.Collect(maps.Keys(ratePeriods)), codes(t, "analysis.rs", "Per")...)
	check("comparisons", slices.Collect(maps.Keys(comparisons)), codes(t, "analysis.rs", "Place")...)
	check("patterns", slices.Collect(maps.Keys(patternKinds)), codes(t, "analysis.rs", "PatternKind")...)
	check("missing dates", slices.Collect(maps.Keys(missingDates)), codes(t, "request.rs", "MissingDates")...)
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

func TestPartsOfAPatternHaveNames(t *testing.T) {
	for _, tt := range []struct {
		kind string
		part int
		want string
	}{
		{"weekday", 1, "Monday"}, {"weekday", 7, "Sunday"}, {"hour", 0, "00:00"}, {"hour", 14, "14:00"},
		{"weekOfMonth", 3, "days 15 to 21"}, {"weekOfMonth", 5, "days 29 to the end"}, {"month", 12, "December"}, {"quarter", 4, "Q4"},
	} {
		if got := partName(tt.kind, tt.part); got != tt.want {
			t.Errorf("%s %d: got %q, want %q", tt.kind, tt.part, got, tt.want)
		}
	}
}

func TestErrorsNeverQuoteTheData(t *testing.T) {
	_, err := Run(t.Context(), Request{Config: json.RawMessage(`{}`), Choices: Choices{MissingDates: "secret-value"}})
	if err == nil || strings.Contains(err.Error(), "secret-value") {
		t.Errorf("got %v", err)
	}
}
