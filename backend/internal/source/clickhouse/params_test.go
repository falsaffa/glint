package clickhouse

import (
	"strings"
	"testing"

	"github.com/falsaffa/glint/backend/internal/source"
)

func TestWritingValues(t *testing.T) {
	const big = "123456789012345678901234567890"
	for _, tt := range []struct {
		typ      source.Type
		in       source.Value
		as, sent string
	}{
		{source.Date, source.Value{Text: "2026-01-31"}, "Date32", "2026-01-31"},
		{source.Moment, source.Value{Text: "2026-01-31 00:00:00+03:00"}, "DateTime64(6, 'UTC')", "2026-01-30 21:00:00.000000"},
		{source.Moment, source.Value{Text: "2026-01-31 10:00:00.5Z"}, "DateTime64(6, 'UTC')", "2026-01-31 10:00:00.500000"},
		{source.Bool, source.Value{Text: "true"}, "Bool", "true"},
		{source.Text, source.Value{List: []string{"a", `it's`, `\`, "\t\n\r\x00"}}, "Array(String)", `['a','it\'s','\\','\t\n\r\0']`},
		{source.Text, source.Value{List: []string{}}, "Array(String)", "[]"},
		{source.Float32, source.Value{Text: "0.1"}, "Float32", "0.1"},
		{source.Float64, source.Value{Text: "0.1"}, "Float64", "0.1"},
		// ClickHouse refuses some whole numbers as people write them.
		{source.Number, source.Value{Text: "7"}, "Int256", "7"},
		{source.Number, source.Value{Text: "+7"}, "Int256", "7"},
		{source.Number, source.Value{Text: "-007.00"}, "Int256", "-7"},
		{source.Number, source.Value{Text: "1e3"}, "Int256", "1000"},
		{source.Number, source.Value{Text: big}, "Int256", big},
		{source.Decimal, source.Value{Text: big}, "Int256", big},
		{source.Number, source.Value{Text: "7.5"}, "Float64", "7.5"},
		{source.Decimal, source.Value{Text: "7.50"}, "Decimal(76, 1)", "7.5"},
		{source.Number, source.Value{Text: big + ".25"}, "Decimal(76, 2)", big + ".25"},
		// These don't fit in a Decimal.
		{source.Decimal, source.Value{Text: "1e-90"}, "Float64", "1e-90"},
		{source.Decimal, source.Value{Text: "1e300"}, "Float64", "1e300"},
		{source.Number, source.Value{Text: "1e999999999"}, "Float64", "1e999999999"},
	} {
		as, sent, err := write(tt.typ, tt.in)
		if err != nil || as != tt.as || sent != tt.sent {
			t.Errorf("%v: got %s %q, %v, want %s %q", tt.in, as, sent, err, tt.as, tt.sent)
		}
	}
	if _, _, err := write(source.Unknown, source.Value{Text: "x"}); err == nil {
		t.Error("wrote a value without a type")
	}
}

func TestPlaceholdersGetTypes(t *testing.T) {
	got := WithTypes("SELECT '{glint_1}', a.glint_2 -- {glint_1}\nWHERE a = {glint_1} AND b IN { glint_12 } AND c = {other}", func(n int) string {
		return map[int]string{1: "Date32", 12: "Array(String)"}[n]
	})
	if want := "SELECT '{glint_1}', a.glint_2 -- {glint_1}\nWHERE a = {glint_1:Date32} AND b IN { glint_12:Array(String) } AND c = {other}"; got != want {
		t.Errorf("got %s", got)
	}
}

func TestTheTypeInAMessage(t *testing.T) {
	for message, want := range map[string]string{
		"Illegal type Array(Nullable(DateTime)) of argument of function lower: In scope SELECT Array(1)": "Nullable(DateTime)",
		"Illegal type Array(Enum8('a)' = 1, 'b' = 2)) of argument":                                       "Enum8('a)' = 1, 'b' = 2)",
		"Illegal type String of argument of function length: In scope SELECT Array(Date)":                "",
		"Array(never closed": "",
		"":                   "",
	} {
		if got := listed(message); got != want {
			t.Errorf("%s: got %q, want %q", message, got, want)
		}
	}
}

func TestTooManyValues(t *testing.T) {
	param := source.Param{Type: source.Text, Format: func(source.Type) (source.Value, error) {
		return source.Value{List: []string{strings.Repeat("x", maxField)}}, nil
	}}
	_, _, err := fill("SELECT 1 WHERE a IN {glint_1}", []source.Param{param})
	if err == nil || err.Error() != "A filter has too many values for ClickHouse, which takes up to 128 KB of them. Choose fewer." {
		t.Errorf("got %v", err)
	}
}
