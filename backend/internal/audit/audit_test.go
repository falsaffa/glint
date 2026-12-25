package audit

import (
	"testing"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
)

func TestEveryActionHasAKind(t *testing.T) {
	for number, name := range glintv1.AuditAction_name {
		if _, ok := kinds[Action(number)]; !ok && number != 0 {
			t.Errorf("%s needs a kind, for the page's filter", name)
		}
	}
}

func TestJoin(t *testing.T) {
	for want, names := range map[string][]string{
		"": nil, "a": {"a"}, "a and b": {"a", "b"}, "a, b, and c": {"a", "b", "c"},
	} {
		if got := Join(names); got != want {
			t.Errorf("got %q, want %q", got, want)
		}
	}
}
