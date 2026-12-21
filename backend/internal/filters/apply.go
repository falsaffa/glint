package filters

import (
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	pgquery "github.com/wasilibs/go-pgquery"
)

// Value is what to use in place of what some targets' SQL says. It holds one
// kind of value: Text, Number, or Bool when set, Any when true, and otherwise
// the period in Range.
type Value struct {
	// Name is the filter's, for messages. It may be empty.
	Name    string
	Targets []string
	Range   Range
	Text    *TextValues
	Number  *NumberRange
	Bool    *BoolValue
	// Any means no condition at all: every target's conditions become TRUE.
	Any bool
}

// KindOf is the kind of value v holds. Any fits every kind, so it has none.
func (v Value) KindOf() (Kind, bool) {
	switch {
	case v.Any:
		return "", false
	case v.Text != nil:
		return Text, true
	case v.Number != nil:
		return Number, true
	case v.Bool != nil:
		return Boolean, true
	}
	return Date, true
}

// filterName names v's filter in a message.
func (v Value) filterName() string {
	if v.Name == "" {
		return "A filter"
	}
	return "The filter “" + v.Name + "”"
}

// kindWords says what values of a kind are, in a message.
var kindWords = map[Kind]string{Date: "dates", Text: "text", Number: "numbers", Boolean: "true or false"}

// Error is a reason filters couldn't be applied, written for the user.
type Error struct{ Message string }

func (e *Error) Error() string { return e.Message }

func failf(format string, args ...any) error { return &Error{Message: fmt.Sprintf(format, args...)} }

// Applied is SQL with filter values in place, and its parameters.
type Applied struct {
	SQL    string
	Params []Param
}

// Param is one value for a parameter, worked out for one run.
type Param struct {
	kind paramKind
	// For a date or a clock time, t holds it in UTC. For a moment, t is it.
	t time.Time
	// For a text list, the values.
	list []string
	// For a number, as written.
	number string
	// For true or false.
	boolean bool
	// The filter's name, for messages, as filterName gives it.
	filter string
}

type paramKind int

const (
	// date is a calendar day: in a timestamp column, it means its midnight.
	date paramKind = iota
	// clock is a time on the clock, with no offset.
	clock
	// moment is a single moment, such as one written with an offset.
	moment
	// textList is a list of values, sent as an array of the column's type.
	textList
	// number is a number as written.
	number
	// boolean is true or false.
	boolean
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
		kind, hasKind := v.KindOf()
		var from, to *end
		if kind == Date && hasKind {
			var err error
			if from, to, err = v.Range.resolve(now, loc); err != nil {
				return Applied{}, err
			}
		}
		if err := v.Check(); err != nil {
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
			if hasKind && t.Kind != kind {
				if kind == Date {
					return Applied{}, failf("The conditions on %s in the %s aren't dates, so a period can't change them.", t.Column, t.Place)
				}
				return Applied{}, failf("%s holds %s, and the conditions on %s in the %s hold %s.", v.filterName(), kindWords[kind], t.Column, t.Place, kindWords[t.Kind])
			}
			if used[key] {
				return Applied{}, failf("Two filter values are for the conditions on %s in the %s.", t.Column, t.Place)
			}
			used[key] = true

			// add makes p the next parameter, and gives its placeholder.
			add := func(p Param) string {
				p.filter = v.filterName()
				params = append(params, p)
				return fmt.Sprintf("$%d", len(params))
			}
			var parts []string
			switch {
			case !hasKind:
				// Any: no condition.
			case kind == Text && v.Text.Negated:
				parts = append(parts, fmt.Sprintf("%s <> ALL(%s)", t.Column, add(Param{kind: textList, list: v.Text.Values})))
			case kind == Text:
				parts = append(parts, fmt.Sprintf("%s = ANY(%s)", t.Column, add(Param{kind: textList, list: v.Text.Values})))
			case kind == Number && v.Number.equals():
				parts = append(parts, fmt.Sprintf("%s = %s", t.Column, add(Param{kind: number, number: v.Number.From.Value})))
			case kind == Number:
				if b := v.Number.From; b != nil {
					parts = append(parts, fmt.Sprintf("%s %s %s", t.Column, map[bool]string{true: ">=", false: ">"}[b.Inclusive], add(Param{kind: number, number: b.Value})))
				}
				if b := v.Number.To; b != nil {
					parts = append(parts, fmt.Sprintf("%s %s %s", t.Column, map[bool]string{true: "<=", false: "<"}[b.Inclusive], add(Param{kind: number, number: b.Value})))
				}
			case kind == Boolean:
				p := add(Param{kind: boolean, boolean: v.Bool.Value})
				if v.Bool.OrEmpty {
					parts = append(parts, fmt.Sprintf("(%s = %s OR %s IS NULL)", t.Column, p, t.Column))
				} else {
					parts = append(parts, fmt.Sprintf("%s = %s", t.Column, p))
				}
			default:
				if from != nil {
					parts = append(parts, fmt.Sprintf("%s %s %s", t.Column, map[bool]string{true: ">=", false: ">"}[from.inclusive], add(from.param)))
				}
				if to != nil {
					parts = append(parts, fmt.Sprintf("%s %s %s", t.Column, map[bool]string{true: "<=", false: "<"}[to.inclusive], add(to.param)))
				}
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

// Check refuses a value that can't be a condition, before any SQL changes.
func (v Value) Check() error {
	name := v.filterName()
	switch {
	case v.Any:
	case v.Text == nil && v.Number == nil && v.Bool == nil:
		// A period is checked by working it out.
		if _, _, err := v.Range.resolve(time.Now(), time.UTC); err != nil {
			return err
		}
	case v.Text != nil:
		if len(v.Text.Values) == 0 {
			return failf("%s has no values. Choose at least one, or choose Any.", name)
		}
		if len(v.Text.Values) > maxTextValues {
			return failf("%s has %d values, and a filter can have at most %d.", name, len(v.Text.Values), maxTextValues)
		}
	case v.Number != nil:
		r := v.Number
		if r.From == nil && r.To == nil {
			return failf("%s needs a number.", name)
		}
		for _, b := range []*NumberBound{r.From, r.To} {
			if b != nil && !decimal.MatchString(strings.TrimSpace(b.Value)) {
				return failf("%s needs a number, and “%s” isn't one.", name, b.Value)
			}
		}
	}
	return nil
}

// maxTextValues is the most values a text filter can have.
const maxTextValues = 1000

// equals reports whether r is a single number.
func (r *NumberRange) equals() bool {
	return r.From != nil && r.To != nil && r.From.Inclusive && r.To.Inclusive && r.From.Value == r.To.Value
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
	switch p.kind {
	case textList:
		return p.formatList(oid)
	case number:
		return p.formatNumber(oid, p.number)
	case boolean:
		if oid != pgtype.BoolOID {
			return "", failf("%s is true or false, and its column holds something else.", p.filter)
		}
		return strconv.FormatBool(p.boolean), nil
	}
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

// formatList writes a text list as an array of the column's type, whatever
// that is: text, varchar, uuid, an enum, or a number. Each value is quoted,
// so a comma or brace in one stays part of it.
func (p Param) formatList(oid uint32) (string, error) {
	element, known := arrayElements[oid]
	var b strings.Builder
	b.WriteByte('{')
	for i, v := range p.list {
		if known {
			if _, err := p.formatNumberOrText(element, v); err != nil {
				return "", err
			}
		}
		if i > 0 {
			b.WriteByte(',')
		}
		b.WriteByte('"')
		b.WriteString(strings.NewReplacer(`\`, `\\`, `"`, `\"`).Replace(v))
		b.WriteByte('"')
	}
	b.WriteByte('}')
	return b.String(), nil
}

// arrayElements gives the element type of the array types whose values
// Glint checks itself. Postgres checks the rest, such as enums.
var arrayElements = map[uint32]uint32{
	pgtype.Int2ArrayOID:    pgtype.Int2OID,
	pgtype.Int4ArrayOID:    pgtype.Int4OID,
	pgtype.Int8ArrayOID:    pgtype.Int8OID,
	pgtype.NumericArrayOID: pgtype.NumericOID,
	pgtype.Float4ArrayOID:  pgtype.Float4OID,
	pgtype.Float8ArrayOID:  pgtype.Float8OID,
	pgtype.UUIDArrayOID:    pgtype.UUIDOID,
	pgtype.TextArrayOID:    pgtype.TextOID,
	pgtype.VarcharArrayOID: pgtype.VarcharOID,
	pgtype.BPCharArrayOID:  pgtype.BPCharOID,
}

// formatNumberOrText checks one value of a list against its element type.
func (p Param) formatNumberOrText(oid uint32, v string) (string, error) {
	switch oid {
	case pgtype.UUIDOID:
		if !uuidPattern.MatchString(v) {
			return "", failf("%s is for IDs, and “%s” isn't one.", p.filter, v)
		}
		return v, nil
	case pgtype.TextOID, pgtype.VarcharOID, pgtype.BPCharOID:
		return v, nil
	}
	return p.formatNumber(oid, v)
}

// decimal is a number as people write it: 12, -3.5, .5, or 1e6.
var decimal = regexp.MustCompile(`^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$`)

var uuidPattern = regexp.MustCompile(`^\{?[0-9a-fA-F]{8}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{12}\}?$`)

// formatNumber checks a number against the column's type, and writes it as
// written. A column of another type, such as text, gets it as written.
func (p Param) formatNumber(oid uint32, v string) (string, error) {
	v = strings.TrimSpace(v)
	bits := map[uint32]int{pgtype.Int2OID: 16, pgtype.Int4OID: 32, pgtype.Int8OID: 64}[oid]
	switch {
	case bits > 0:
		if _, err := strconv.ParseInt(v, 10, bits); err != nil {
			if !decimal.MatchString(v) {
				return "", failf("%s needs a number, and “%s” isn't one.", p.filter, v)
			}
			return "", failf("%s needs a whole number in its column's range, and “%s” isn't one.", p.filter, v)
		}
	case oid == pgtype.NumericOID || oid == pgtype.Float4OID || oid == pgtype.Float8OID:
		if !decimal.MatchString(v) {
			return "", failf("%s needs a number, and “%s” isn't one.", p.filter, v)
		}
	}
	return v, nil
}
