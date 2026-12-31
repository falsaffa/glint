package filters

import (
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/falsaffa/glint/backend/internal/source"
)

var newYork, _ = time.LoadLocation("America/New_York")

// now is a Monday afternoon in New York.
var now = time.Date(2026, 12, 21, 15, 30, 0, 0, newYork)

func since(value string) Range { return Range{From: &Bound{Value: value, Inclusive: true}} }

func TestApplyingRewritesOnlyTheTargets(t *testing.T) {
	sql := `SELECT * FROM orders o
WHERE o.created_at >= '2026-01-01' AND o.created_at < '2026-02-01' AND o.status = 'paid'
ORDER BY 1`
	key := Find(Postgres, sql, orders).Targets[0].Key

	tests := []struct {
		name   string
		value  Range
		want   string
		params int
	}{
		{
			name:   "a relative period",
			value:  Range{Relative: &Relative{Kind: Last, Count: 30, Unit: Day}},
			want:   "WHERE (o.created_at >= $1) AND TRUE AND o.status = 'paid'",
			params: 1,
		},
		{
			name:   "between two dates",
			value:  Range{From: &Bound{"2026-03-01", true}, To: &Bound{"2026-04-01", false}},
			want:   "WHERE (o.created_at >= $1 AND o.created_at < $2) AND TRUE AND o.status = 'paid'",
			params: 2,
		},
		{
			name:   "up to and including a time",
			value:  Range{To: &Bound{"2026-03-01T12:00:00", true}},
			want:   "WHERE (o.created_at <= $1) AND TRUE AND o.status = 'paid'",
			params: 1,
		},
		{
			name:  "all time",
			value: Range{AllTime: true},
			want:  "WHERE TRUE AND TRUE AND o.status = 'paid'",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			applied, err := Apply(Postgres, sql, orders, []Value{{Targets: []string{key}, Range: tt.value}}, now, newYork)
			if err != nil {
				t.Fatal(err)
			}
			want := "SELECT * FROM orders o\n" + tt.want + "\nORDER BY 1"
			if applied.SQL != want {
				t.Errorf("got\n%s\nwant\n%s", applied.SQL, want)
			}
			if len(applied.Params) != tt.params {
				t.Errorf("got %d parameters, want %d", len(applied.Params), tt.params)
			}
		})
	}
}

func TestOneValueCanChangeSeveralTargets(t *testing.T) {
	sql := `WITH o AS (SELECT * FROM orders WHERE created_at >= '2026-01-01'),
r AS (SELECT * FROM refunds WHERE created_at BETWEEN '2026-01-01' AND '2026-01-31')
SELECT * FROM o, r WHERE o.created_at < now()`
	found := Find(Postgres, sql, orders).Targets
	applied, err := Apply(Postgres, sql, orders, []Value{
		{Targets: []string{found[0].Key, found[1].Key}, Range: since("2026-06-01")},
	}, now, newYork)
	if err != nil {
		t.Fatal(err)
	}
	want := `WITH o AS (SELECT * FROM orders WHERE (created_at >= $1)),
r AS (SELECT * FROM refunds WHERE (created_at >= $2))
SELECT * FROM o, r WHERE o.created_at < now()`
	if applied.SQL != want || len(applied.Params) != 2 {
		t.Errorf("got\n%s\nwith %d parameters", applied.SQL, len(applied.Params))
	}
}

func TestValuesThatCantBeApplied(t *testing.T) {
	sql := `SELECT * FROM orders WHERE created_at >= '2026-01-01'`
	key := Find(Postgres, sql, orders).Targets[0].Key
	tests := map[string][]Value{
		"A filter's conditions aren't in the SQL any more. Edit the filter, or put the conditions back.": {
			{Targets: []string{"main/where/updated_at"}, Range: since("2026-01-01")},
		},
		"Two filter values are for the conditions on created_at in the main query.": {
			{Targets: []string{key}, Range: since("2026-01-01")}, {Targets: []string{key}, Range: since("2026-02-01")},
		},
		// A value is only ever read as a date or a time. It can't become SQL.
		`"2026-01-01'; DROP TABLE orders; --" isn't a date or time Glint can read. Write it like 2026-01-31 or 2026-01-31T09:00:00.`: {
			{Targets: []string{key}, Range: since("2026-01-01'; DROP TABLE orders; --")},
		},
		"Choose when the period starts, ends, or both.": {{Targets: []string{key}}},
		"Choose a number of days between 1 and 10,000.": {
			{Targets: []string{key}, Range: Range{Relative: &Relative{Kind: Last, Count: 0, Unit: Day}}},
		},
	}
	for want, values := range tests {
		_, err := Apply(Postgres, sql, orders, values, now, newYork)
		var applyErr *Error
		if !errors.As(err, &applyErr) || applyErr.Message != want {
			t.Errorf("got %v, want %q", err, want)
		}
	}

	if _, err := Apply(Postgres, `SELECT * FROM orders WHERE`, orders, []Value{{Targets: []string{key}, Range: since("2026-01-01")}}, now, newYork); err == nil {
		t.Error("SQL that can't be read can't be filtered")
	}
	if applied, err := Apply(Postgres, `SELECT * FROM orders WHERE`, orders, nil, now, newYork); err != nil || applied.SQL != `SELECT * FROM orders WHERE` {
		t.Error("with no values, the SQL runs as written, even if Glint can't read it")
	}
}

func TestPeriodsAreWorkedOutWhenTheyRun(t *testing.T) {
	// Each period is shown as it reaches a date column and a timestamptz column.
	tests := []struct {
		value Range
		want  string
	}{
		{Range{Relative: &Relative{Kind: This, Unit: Day}}, "[2026-12-21, 2026-12-22)"},
		{Range{Relative: &Relative{Kind: Previous, Unit: Day}}, "[2026-12-20, 2026-12-21)"},
		{Range{Relative: &Relative{Kind: This, Unit: Week}}, "[2026-12-21, 2026-12-28)"},
		{Range{Relative: &Relative{Kind: Previous, Unit: Week}}, "[2026-12-14, 2026-12-21)"},
		{Range{Relative: &Relative{Kind: Previous, Unit: Month}}, "[2026-11-01, 2026-12-01)"},
		{Range{Relative: &Relative{Kind: This, Unit: Quarter}}, "[2026-10-01, 2027-01-01)"},
		{Range{Relative: &Relative{Kind: Previous, Unit: Quarter}}, "[2026-07-01, 2026-10-01)"},
		{Range{Relative: &Relative{Kind: Previous, Unit: Year}}, "[2025-01-01, 2026-01-01)"},
		{Range{Relative: &Relative{Kind: Last, Count: 30, Unit: Day}}, "[2026-11-21, …)"},
		{Range{Relative: &Relative{Kind: Last, Count: 2, Unit: Quarter}}, "[2026-06-21, …)"},
		{since("2026-01-01T09:00:00Z"), "[2026-01-01, …)"},
	}
	for _, tt := range tests {
		from, to, err := tt.value.resolve(now, newYork)
		if err != nil {
			t.Fatal(err)
		}
		got := "[" + format(t, from, source.Date) + ", " + format(t, to, source.Date) + ")"
		if got != tt.want {
			t.Errorf("%s: got %s, want %s", describeRange(&tt.value), got, tt.want)
		}
	}

	// The last 30 days end now, so they start at this time of day.
	from, _, _ := Range{Relative: &Relative{Kind: Last, Count: 30, Unit: Day}}.resolve(now, newYork)
	if got := format(t, from, source.Moment); got != "2026-11-21 15:30:00-05:00" {
		t.Errorf("the last 30 days start at %s", got)
	}
}

// A month can be too short to have today's day. Counting back to it gives its
// last day, as databases do, and never a day in the month after it.
func TestCountingBackToAShorterMonth(t *testing.T) {
	tests := []struct {
		today string
		count int
		unit  Unit
		want  string
	}{
		{"2026-12-31", 3, Month, "2026-09-30"},
		{"2026-12-31", 1, Quarter, "2026-09-30"},
		{"2026-12-31", 2, Month, "2026-10-31"},
		{"2026-12-31", 10, Month, "2026-02-28"},
		{"2026-12-31", 15, Month, "2025-09-30"},
		{"2026-03-29", 1, Month, "2026-02-28"},
		{"2028-03-31", 1, Month, "2028-02-29"},
		{"2028-02-29", 1, Year, "2027-02-28"},
		{"2028-02-29", 4, Year, "2024-02-29"},
		// The clocks changed in between, and the time of day stays.
		{"2026-01-31", 3, Month, "2025-10-31"},
		{"2026-02-28", 1, Month, "2026-01-28"},
	}
	for _, tt := range tests {
		today, err := time.ParseInLocation(time.DateOnly, tt.today, newYork)
		if err != nil {
			t.Fatal(err)
		}
		// 23:30 here is already the next day in UTC.
		from, _, err := Range{Relative: &Relative{Kind: Last, Count: tt.count, Unit: tt.unit}}.resolve(today.Add(23*time.Hour+30*time.Minute), newYork)
		if err != nil {
			t.Fatal(err)
		}
		if got := format(t, from, source.Date); got != tt.want {
			t.Errorf("on %s, the last %d %ss start on %s, want %s", tt.today, tt.count, tt.unit, got, tt.want)
		}
		if got := format(t, from, source.Moment); !strings.HasPrefix(got, tt.want+" 23:30:00") {
			t.Errorf("on %s, the last %d %ss start at %s, want 23:30 on %s", tt.today, tt.count, tt.unit, got, tt.want)
		}
	}
}

func format(t *testing.T, e *end, typ source.Type) string {
	t.Helper()
	if e == nil {
		return "…"
	}
	v, err := e.param.Format(typ, newYork)
	if err != nil {
		t.Fatal(err)
	}
	return v.Text
}

// show writes a parameter's value for comparing, with a list in brackets.
func show(v source.Value) string {
	if v.List != nil {
		return fmt.Sprint(v.List)
	}
	return v.Text
}

func TestParametersMatchTheColumnType(t *testing.T) {
	param := func(s string) Param {
		p, err := parseParam(s)
		if err != nil {
			t.Fatal(err)
		}
		return p
	}
	tests := []struct {
		param Param
		typ   source.Type
		want  string
	}{
		// A day starts at midnight where the data is, which moves with the clocks.
		{param("2026-03-08"), source.Moment, "2026-03-08 00:00:00-05:00"},
		{param("2026-03-09"), source.Moment, "2026-03-09 00:00:00-04:00"},
		{param("2026-03-08"), source.Clock, "2026-03-08 00:00:00"},
		{param("2026-03-08"), source.Date, "2026-03-08"},
		{param("2026-07-01T09:30:00"), source.Moment, "2026-07-01 09:30:00-04:00"},
		{param("2026-07-01T09:30:00.25"), source.Clock, "2026-07-01 09:30:00.25"},
		// A moment with an offset stays the same moment.
		{param("2026-07-01T23:30:00Z"), source.Moment, "2026-07-01 23:30:00Z"},
		{param("2026-07-01T23:30:00Z"), source.Clock, "2026-07-01 19:30:00"},
		{param("2026-07-02T01:30:00+02:00"), source.Date, "2026-07-01"},
	}
	for _, tt := range tests {
		got, err := tt.param.Format(tt.typ, newYork)
		if err != nil || got.Text != tt.want {
			t.Errorf("got %q, %v, want %q", got, err, tt.want)
		}
	}
	if _, err := param("2026-01-01").Format(source.Text, newYork); err == nil || !strings.Contains(err.Error(), "only filter dates and times") {
		t.Errorf("a text column gave %v", err)
	}
}

func TestApplyingOtherKinds(t *testing.T) {
	sql := `SELECT * FROM orders o
WHERE o.status IN ('paid', 'sent') AND o.total >= 10 AND o.total < 100 AND o.is_paid AND o.created_at >= '2026-01-01'`
	found := Find(Postgres, sql, orders)
	keyOf := func(k Kind) string {
		for _, target := range found.Targets {
			if target.Kind == k {
				return target.Key
			}
		}
		t.Fatalf("no %s target in %+v", k, found.Targets)
		return ""
	}
	text, num, boolean := keyOf(Text), keyOf(Number), keyOf(Boolean)
	rest := " AND o.created_at >= '2026-01-01'"

	tests := []struct {
		name   string
		value  Value
		want   string
		params []string
	}{
		{
			name:   "is one of",
			value:  Value{Targets: []string{text}, Text: &TextValues{Values: []string{"paid", `a "quoted", {braced} \ value`}}},
			want:   "WHERE (o.status = ANY($1)) AND o.total >= 10 AND o.total < 100 AND o.is_paid",
			params: []string{`[paid a "quoted", {braced} \ value]`},
		},
		{
			name:   "is not one of",
			value:  Value{Targets: []string{text}, Text: &TextValues{Values: []string{"paid"}, Negated: true}},
			want:   "WHERE (o.status <> ALL($1)) AND",
			params: []string{"[paid]"},
		},
		{
			name:   "between",
			value:  Value{Targets: []string{num}, Number: &NumberRange{From: &NumberBound{"5", true}, To: &NumberBound{"9.99", true}}},
			want:   "AND (o.total >= $1 AND o.total <= $2) AND TRUE AND o.is_paid",
			params: []string{"5", "9.99"},
		},
		{
			name:   "equals",
			value:  Value{Targets: []string{num}, Number: &NumberRange{From: &NumberBound{"5", true}, To: &NumberBound{"5", true}}},
			want:   "AND (o.total = $1) AND TRUE AND",
			params: []string{"5"},
		},
		{
			name:   "over",
			value:  Value{Targets: []string{num}, Number: &NumberRange{From: &NumberBound{"5", false}}},
			want:   "AND (o.total > $1) AND TRUE AND",
			params: []string{"5"},
		},
		{
			name:   "false",
			value:  Value{Targets: []string{boolean}, Bool: &BoolValue{Value: false}},
			want:   "AND o.total < 100 AND (o.is_paid = $1)" + rest,
			params: []string{"false"},
		},
		{
			name:  "any",
			value: Value{Targets: []string{num}, Any: true},
			want:  "AND TRUE AND TRUE AND o.is_paid",
		},
	}
	types := map[Kind]source.Type{Text: source.Text, Number: source.Decimal, Boolean: source.Bool}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			applied, err := Apply(Postgres, sql, orders, []Value{tt.value}, now, newYork)
			if err != nil {
				t.Fatal(err)
			}
			if !strings.Contains(applied.SQL, tt.want) {
				t.Errorf("got\n%s\nwant it to contain\n%s", applied.SQL, tt.want)
			}
			kind, _ := tt.value.KindOf()
			var got []string
			for _, p := range applied.Params {
				v, err := p.Format(types[kind], newYork)
				if err != nil {
					t.Fatal(err)
				}
				got = append(got, show(v))
			}
			if strings.Join(got, "|") != strings.Join(tt.params, "|") {
				t.Errorf("params %q, want %q", got, tt.params)
			}
		})
	}
}

func TestValuesOfTheWrongKindAreRefused(t *testing.T) {
	sql := `SELECT * FROM orders o WHERE o.status = 'paid' AND o.total > 10 AND o.created_at >= '2026-01-01'`
	found := Find(Postgres, sql, orders)
	tests := []struct {
		value Value
		want  string
	}{
		{Value{Name: "Status", Targets: []string{found.Targets[0].Key}, Number: &NumberRange{From: &NumberBound{"1", true}}}, "The filter “Status” holds numbers, and the conditions on o.status"},
		{Value{Targets: []string{found.Targets[1].Key}, Range: since("2026-01-01")}, "aren't dates"},
		{Value{Name: "Total", Targets: []string{found.Targets[1].Key}, Number: &NumberRange{From: &NumberBound{"abc", true}}}, "The filter “Total” needs a number, and “abc” isn't one."},
		{Value{Name: "Total", Targets: []string{found.Targets[1].Key}, Number: &NumberRange{}}, "needs a number"},
		{Value{Name: "Status", Targets: []string{found.Targets[0].Key}, Text: &TextValues{}}, "The filter “Status” has no values."},
	}
	for _, tt := range tests {
		_, err := Apply(Postgres, sql, orders, []Value{tt.value}, now, newYork)
		var e *Error
		if !errors.As(err, &e) || !strings.Contains(e.Message, tt.want) {
			t.Errorf("got %v, want %q", err, tt.want)
		}
	}
}

func TestOtherParametersMatchTheColumnType(t *testing.T) {
	tests := []struct {
		param Param
		typ   source.Type
		want  string
		err   string
	}{
		{Param{kind: number, number: "42"}, source.Int32, "42", ""},
		{Param{kind: number, number: " 9.5 "}, source.Decimal, "9.5", ""},
		{Param{kind: number, number: "9.5"}, source.Int32, "", "needs a whole number"},
		{Param{kind: number, number: "99999"}, source.Int16, "", "needs a whole number"},
		{Param{kind: number, number: "NaN"}, source.Decimal, "", "isn't one"},
		{Param{kind: boolean, boolean: true}, source.Bool, "true", ""},
		{Param{kind: boolean, boolean: true}, source.Text, "", "true or false"},
		{Param{kind: textList, list: []string{"1", "2"}}, source.Int64, "[1 2]", ""},
		{Param{kind: textList, list: []string{"1", "x"}}, source.Int64, "", "“x” isn't one"},
		{Param{kind: textList, list: []string{"6f1c1e2a-8a51-4bfa-9d0e-1f6a3b9c2d4e"}}, source.UUID, "[6f1c1e2a-8a51-4bfa-9d0e-1f6a3b9c2d4e]", ""},
		{Param{kind: textList, list: []string{"nope"}}, source.UUID, "", "is for IDs"},
		// An enum is the database's own type, so Postgres checks its values.
		{Param{kind: textList, list: []string{"online"}}, source.Unknown, "[online]", ""},
	}
	for _, tt := range tests {
		tt.param.filter = "The filter “F”"
		got, err := tt.param.Format(tt.typ, newYork)
		switch {
		case tt.err == "" && (err != nil || show(got) != tt.want):
			t.Errorf("%+v: got %q, %v, want %q", tt.param, got, err, tt.want)
		case tt.err != "" && (err == nil || !strings.Contains(err.Error(), tt.err) || !strings.Contains(err.Error(), "“F”")):
			t.Errorf("%+v: got %v, want %q", tt.param, err, tt.err)
		}
	}
}
