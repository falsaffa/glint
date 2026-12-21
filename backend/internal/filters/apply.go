package filters

import (
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	pgquery "github.com/wasilibs/go-pgquery"
)

// Value is a period to use in place of what some targets' SQL says.
type Value struct {
	Targets []string
	Range   Range
}

// Error is a reason filters couldn't be applied, written for the user.
type Error struct{ Message string }

func (e *Error) Error() string { return e.Message }

func failf(format string, args ...any) error { return &Error{Message: fmt.Sprintf(format, args...)} }

// Applied is SQL with filter values in place, and its parameters.
type Applied struct {
	SQL    string
	Params []Param
}

// Param is one end of a period, worked out for one run.
type Param struct {
	kind paramKind
	// For a date or a clock time, t holds it in UTC. For a moment, t is it.
	t time.Time
}

type paramKind int

const (
	// date is a calendar day: in a timestamp column, it means its midnight.
	date paramKind = iota
	// clock is a time on the clock, with no offset.
	clock
	// moment is a single moment, such as one written with an offset.
	moment
)

// Apply rewrites sql so the targets named in values use the values' periods.
// The SQL changes only where those targets' conditions are. Values become
// parameters, never SQL. Relative periods are worked out from now in loc, and
// tables must be what was given to Find.
func Apply(sql string, tables Tables, values []Value, now time.Time, loc *time.Location) (Applied, error) {
	if len(values) == 0 {
		return Applied{SQL: sql}, nil
	}
	found := Find(sql, tables)
	if found.Unreadable != "" {
		return Applied{}, &Error{Message: found.Unreadable}
	}
	byKey := map[string]Target{}
	for _, t := range found.Targets {
		byKey[t.Key] = t
	}

	type replacement struct {
		span Span
		text string
	}
	var (
		replacements []replacement
		params       []Param
		used         = map[string]bool{}
	)
	for _, v := range values {
		from, to, err := v.Range.resolve(now, loc)
		if err != nil {
			return Applied{}, err
		}
		if len(v.Targets) == 0 {
			return Applied{}, failf("A filter value doesn't say which conditions it's for.")
		}
		for _, key := range v.Targets {
			t, ok := byKey[key]
			if !ok {
				return Applied{}, failf("A filter's conditions aren't in the SQL any more. Edit the filter, or put the conditions back.")
			}
			if t.Kind != Date {
				return Applied{}, failf("The conditions on %s in the %s aren't dates, so a period can't change them.", t.Column, t.Place)
			}
			if used[key] {
				return Applied{}, failf("Two filter values are for the conditions on %s in the %s.", t.Column, t.Place)
			}
			used[key] = true

			var parts []string
			if from != nil {
				params = append(params, from.param)
				parts = append(parts, fmt.Sprintf("%s %s $%d", t.Column, map[bool]string{true: ">=", false: ">"}[from.inclusive], len(params)))
			}
			if to != nil {
				params = append(params, to.param)
				parts = append(parts, fmt.Sprintf("%s %s $%d", t.Column, map[bool]string{true: "<=", false: "<"}[to.inclusive], len(params)))
			}
			text := "TRUE"
			if len(parts) > 0 {
				text = "(" + strings.Join(parts, " AND ") + ")"
			}
			// The first condition gets the new period, and the rest step aside.
			for _, c := range t.Conditions {
				replacements = append(replacements, replacement{span: c, text: text})
				text = "TRUE"
			}
		}
	}

	// Replace from the end, so earlier positions stay correct.
	slices.SortFunc(replacements, func(a, b replacement) int { return b.span.Start - a.span.Start })
	out := sql
	for _, r := range replacements {
		out = out[:r.span.Start] + r.text + out[r.span.End:]
	}
	if _, err := pgquery.Parse(out); err != nil {
		return Applied{}, failf("Glint couldn't apply the filters to this SQL.")
	}
	return Applied{SQL: out, Params: params}, nil
}

// end is one end of a period, ready to be a parameter.
type end struct {
	param     Param
	inclusive bool
}

// resolve works out the ends of a period at now. Either can be nil.
func (r Range) resolve(now time.Time, loc *time.Location) (from, to *end, err error) {
	switch {
	case r.AllTime:
		return nil, nil, nil
	case r.Relative != nil:
		return r.Relative.resolve(now, loc)
	case r.From == nil && r.To == nil:
		return nil, nil, failf("Choose when the period starts, ends, or both.")
	}
	bound := func(b *Bound) (*end, error) {
		if b == nil {
			return nil, nil
		}
		p, err := parseParam(b.Value)
		if err != nil {
			return nil, err
		}
		return &end{param: p, inclusive: b.Inclusive}, nil
	}
	if from, err = bound(r.From); err != nil {
		return nil, nil, err
	}
	if to, err = bound(r.To); err != nil {
		return nil, nil, err
	}
	return from, to, nil
}

func (r Relative) resolve(now time.Time, loc *time.Location) (*end, *end, error) {
	now = now.In(loc)
	if r.Kind == Last {
		if r.Count < 1 || r.Count > 10000 {
			return nil, nil, failf("Choose a number of %ss between 1 and 10,000.", r.Unit)
		}
		years, months, days := 0, 0, 0
		switch r.Unit {
		case Day:
			days = -r.Count
		case Week:
			days = -7 * r.Count
		case Month:
			months = -r.Count
		case Quarter:
			months = -3 * r.Count
		case Year:
			years = -r.Count
		default:
			return nil, nil, failf("Choose a unit of time.")
		}
		return &end{param: Param{kind: moment, t: now.AddDate(years, months, days)}, inclusive: true}, nil, nil
	}

	// The current unit starts on this day.
	y, m, d := now.Date()
	start := time.Date(y, m, d, 0, 0, 0, 0, time.UTC)
	var next func(time.Time, int) time.Time
	switch r.Unit {
	case Day:
		next = func(t time.Time, n int) time.Time { return t.AddDate(0, 0, n) }
	case Week:
		// Weeks start on Monday.
		start = start.AddDate(0, 0, -((int(start.Weekday()) + 6) % 7))
		next = func(t time.Time, n int) time.Time { return t.AddDate(0, 0, 7*n) }
	case Month:
		start = time.Date(y, m, 1, 0, 0, 0, 0, time.UTC)
		next = func(t time.Time, n int) time.Time { return t.AddDate(0, n, 0) }
	case Quarter:
		start = time.Date(y, m-(m-1)%3, 1, 0, 0, 0, 0, time.UTC)
		next = func(t time.Time, n int) time.Time { return t.AddDate(0, 3*n, 0) }
	case Year:
		start = time.Date(y, 1, 1, 0, 0, 0, 0, time.UTC)
		next = func(t time.Time, n int) time.Time { return t.AddDate(n, 0, 0) }
	default:
		return nil, nil, failf("Choose a unit of time.")
	}
	switch r.Kind {
	case This:
	case Previous:
		start = next(start, -1)
	default:
		return nil, nil, failf("Choose a period.")
	}
	return &end{param: Param{kind: date, t: start}, inclusive: true},
		&end{param: Param{kind: date, t: next(start, 1)}, inclusive: false}, nil
}

// parseParam reads a bound as the API gives it: 2026-01-01,
// 2026-01-01T09:00:00, or 2026-01-01T09:00:00+02:00.
func parseParam(s string) (Param, error) {
	normal, ok := parseTime(s)
	if !ok {
		return Param{}, failf("%q isn't a date or time Glint can read. Write it like 2026-01-31 or 2026-01-31T09:00:00.", s)
	}
	if !strings.Contains(normal, "T") {
		t, err := time.Parse(time.DateOnly, normal)
		return Param{kind: date, t: t}, err
	}
	if t, err := time.Parse(time.RFC3339Nano, normal); err == nil {
		return Param{kind: moment, t: t}, nil
	}
	t, err := time.Parse("2006-01-02T15:04:05.999999", normal)
	return Param{kind: clock, t: t}, err
}

// Format writes the parameter for a column of type oid, as Postgres reads it.
// Dates and clock times are in loc.
func (p Param) Format(oid uint32, loc *time.Location) (string, error) {
	wall := p.t
	if p.kind == moment {
		wall = p.t.In(loc)
	}
	switch oid {
	case pgtype.DateOID:
		return wall.Format(time.DateOnly), nil
	case pgtype.TimestampOID:
		return wall.Format("2006-01-02 15:04:05.999999"), nil
	case pgtype.TimestamptzOID:
		at := p.t
		if p.kind != moment {
			at = time.Date(wall.Year(), wall.Month(), wall.Day(), wall.Hour(), wall.Minute(), wall.Second(), wall.Nanosecond(), loc)
		}
		return at.Format("2006-01-02 15:04:05.999999Z07:00"), nil
	}
	return "", failf("Glint can only filter dates and times, and one of the filtered columns holds something else.")
}
