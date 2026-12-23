package postgres

import (
	"testing"

	"github.com/falsaffa/glint/backend/internal/source"
)

func TestListsAreWrittenAsArrays(t *testing.T) {
	tests := map[string]source.Value{
		"2026-01-01":              {Text: "2026-01-01"},
		`{"1","2"}`:               {List: []string{"1", "2"}},
		`{"a,b","{c}","\"d\\\""}`: {List: []string{"a,b", "{c}", `"d\"`}},
	}
	for want, value := range tests {
		if got := paramText(value); got != want {
			t.Errorf("got %s, want %s", got, want)
		}
	}
}
