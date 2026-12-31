package filters

import (
	"cmp"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	pgquery "github.com/wasilibs/go-pgquery"

	"github.com/falsaffa/glint/backend/internal/clickhousesql"
	"github.com/falsaffa/glint/backend/internal/googlesql"
	"github.com/falsaffa/glint/backend/internal/source"
	"github.com/falsaffa/glint/backend/internal/source/bigquery"
	"github.com/falsaffa/glint/backend/internal/source/clickhouse"
)

// Value is what to use in place of what some targets' SQL says. It holds one
// kind of value: Text, Number, Bool, or Grain when set, Any when true, and
// otherwise the period in Range.
type Value struct {
	// Name is the filter's, for messages. It may be empty.
	Name    string
	Targets []string
	Range   Range
	Text    *TextValues
	Number  *NumberRange
	Bool    *BoolValue
	// Grain is the unit for a time grain.
	Grain Unit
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
	case v.Grain != "":
		return Grain, true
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
var kindWords = map[Kind]string{Date: "dates", Text: "text", Number: "numbers", Boolean: "true or false", Grain: "a unit of time"}

// Error is a reason filters couldn't be applied, written for the user.
type Error struct{ Message string }

func (e *Error) Error() string { return e.Message }

func failf(format string, args ...any) error { return &Error{Message: fmt.Sprintf(format, args...)} }

// Applied is SQL with filter values in place, and its parameters.
type Applied struct {
	SQL    string
	Params []Param
	// Unsure lists what has to be asked before the SQL can run. It's always
	// empty for Postgres, which says what type each parameter has.
	Unsure []Unsure
}

// Unsure is a target whose column holds a time of a type that neither the
// schema nor the SQL says, such as a CTE's column compared with '2026-01-31'.
// The first of Tests that the database would run says which type it is.
type Unsure struct {
	// Params are the parameters that need the type, counted from 0.
	Params []int
	Tests  []TypeTest
	// Ask is SQL that ClickHouse refuses with the column's type, instead of Tests.
	Ask string
	// Failure is what to say when the type isn't found.
	Failure error
	// what says which filter and column it is, for Not.
	what [3]string
}

// Not is the error for a column that ClickHouse says holds typ, which isn't a
// date or time. It can be "" when ClickHouse didn't say.
func (u Unsure) Not(typ string) error {
	if typ == "" {
		return u.Failure
	}
	return failf("%s can't be used, because %s holds %s in the %s, which isn't a date or time.", u.what[0], u.what[1], typ, u.what[2])
}

// TypeTest is SQL that's valid only if a column is of a type. It isn't for running.
type TypeTest struct {
	Type source.Type
	SQL  string
}

// Param is one value for a parameter, worked out for one run.
type Param struct {
	// Type is what to send it as. It's Unknown for Postgres, which says, and
	// for the parameters in Unsure.
	Type source.Type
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
// parameters, never SQL, except a time grain's unit, which is one of a few
// fixed words. Relative periods are worked out from now in loc, and tables
// must be what was given to Find.
func Apply(dialect Dialect, sql string, tables Tables, values []Value, now time.Time, loc *time.Location) (Applied, error) {
	if len(values) == 0 {
		return Applied{SQL: sql}, nil
	}
	if dialect == Mongo {
		return applyMongo(sql, tables, values, now, loc)
	}
	found := Find(dialect, sql, tables)
	if found.Unreadable != "" {
		return Applied{}, &Error{Message: found.Unreadable}
	}
	uses, err := matchValues(values, found.Targets, "SQL", now, loc)
	if err != nil {
		return Applied{}, err
	}

	type replacement struct {
		span Span
		text string
	}
	var (
		replacements []replacement
		params       []Param
		unsure       []Unsure
	)
	for _, u := range uses {
		v, t, kind, from, to := u.value, u.target, u.kind, u.from, u.to
		if kind == Grain {
			word, ok := unitWords[dialect][v.Grain]
			if !ok {
				return Applied{}, failf("%s can't show %s by %s on this kind of database.", v.filterName(), t.Column, v.Grain)
			}
			for i, unit := range t.Conditions {
				text := word
				if args := t.args[i]; args != "" {
					text = startOf[v.Grain] + args + ")"
				}
				replacements = append(replacements, replacement{span: unit, text: text})
			}
			continue
		}

		// add makes p the next parameter, and gives its placeholder.
		add := func(p Param) string {
			p.filter = v.filterName()
			switch dialect {
			case BigQuery:
				p.Type = typeFor(p, t)
			case ClickHouse:
				p.Type = clickHouseTypeFor(p, t)
			}
			params = append(params, p)
			return dialect.placeholder(len(params))
		}
		before := len(params)
		var parts []string
		column := t.Column
		if t.wrap != "" {
			column = t.wrap + "(" + column + ")"
		}
		switch {
		case !u.hasKind:
			// Any: no condition.
		case kind == Text && v.Text.Negated:
			parts = append(parts, fmt.Sprintf(dialect.noneOf(), column, add(Param{kind: textList, list: v.Text.Values})))
		case kind == Text:
			parts = append(parts, fmt.Sprintf(dialect.anyOf(), column, add(Param{kind: textList, list: v.Text.Values})))
		case kind == Number && v.Number.equals():
			parts = append(parts, fmt.Sprintf("%s = %s", column, add(Param{kind: number, number: v.Number.From.Value})))
		case kind == Number:
			if b := v.Number.From; b != nil {
				parts = append(parts, fmt.Sprintf("%s %s %s", column, map[bool]string{true: ">=", false: ">"}[b.Inclusive], add(Param{kind: number, number: b.Value})))
			}
			if b := v.Number.To; b != nil {
				parts = append(parts, fmt.Sprintf("%s %s %s", column, map[bool]string{true: "<=", false: "<"}[b.Inclusive], add(Param{kind: number, number: b.Value})))
			}
		case kind == Boolean:
			p := add(Param{kind: boolean, boolean: v.Bool.Value})
			if v.Bool.OrEmpty {
				parts = append(parts, fmt.Sprintf("(%s = %s OR %s IS NULL)", column, p, column))
			} else {
				parts = append(parts, fmt.Sprintf("%s = %s", column, p))
			}
		default:
			if from != nil {
				parts = append(parts, fmt.Sprintf("%s %s %s", column, map[bool]string{true: ">=", false: ">"}[from.inclusive], add(from.param)))
			}
			if to != nil {
				parts = append(parts, fmt.Sprintf("%s %s %s", column, map[bool]string{true: "<=", false: "<"}[to.inclusive], add(to.param)))
			}
		}
		text := "TRUE"
		if len(parts) > 0 {
			text = "(" + strings.Join(parts, " AND ") + ")"
		}
		if dialect != Postgres {
			if u, ok := unsureOf(dialect, sql, t, params, before); ok {
				u.Failure = failf("%s can't be used, because Glint couldn't tell what kind of date or time %s holds in the %s.", v.filterName(), t.Column, t.Place)
				u.what = [3]string{v.filterName(), t.Column, t.Place}
				unsure = append(unsure, u)
			}
		}
		// The first condition gets the new period, and the rest step aside.
		for _, c := range t.Conditions {
			replacements = append(replacements, replacement{span: c, text: text})
			text = "TRUE"
		}
	}

	// Replace from the end, so earlier positions stay correct.
	slices.SortFunc(replacements, func(a, b replacement) int { return b.span.Start - a.span.Start })
	out := sql
	for _, r := range replacements {
		out = out[:r.span.Start] + r.text + out[r.span.End:]
	}
	if !dialect.reads(out) {
		return Applied{}, failf("Glint couldn't apply the filters to this SQL.")
	}
	return Applied{SQL: out, Params: params, Unsure: unsure}, nil
}

// use is a value for one target, checked.
type use struct {
	value   Value
	target  Target
	kind    Kind
	hasKind bool
	// from and to are a period's ends, worked out.
	from, to *end
}

// matchValues pairs each value with its targets, and refuses those that don't
// fit them, before anything changes. word is what the query is called.
func matchValues(values []Value, targets []Target, word string, now time.Time, loc *time.Location) ([]use, error) {
	byKey := map[string]Target{}
	for _, t := range targets {
		byKey[t.Key] = t
	}
	var (
		uses []use
		used = map[string]bool{}
	)
	for _, v := range values {
		kind, hasKind := v.KindOf()
		var from, to *end
		if kind == Date && hasKind {
			var err error
			if from, to, err = v.Range.resolve(now, loc); err != nil {
				return nil, err
			}
		}
		if err := v.Check(); err != nil {
			return nil, err
		}
		if len(v.Targets) == 0 {
			return nil, failf("A filter value doesn't say which conditions it's for.")
		}
		for _, key := range v.Targets {
			t, ok := byKey[key]
			if !ok {
				return nil, failf("A filter's conditions aren't in the %s any more. Edit the filter, or put the conditions back.", word)
			}
			if t.Kind == Grain && kind != Grain {
				return nil, failf("%s can't change how %s is grouped in the %s. A time grain takes a unit of time, such as day or month.", v.filterName(), t.Column, t.Place)
			}
			if hasKind && t.Kind != kind {
				if kind == Grain {
					return nil, failf("%s is a time grain, and what it changes on %s in the %s is a condition, which a unit of time can't change.", v.filterName(), t.Column, t.Place)
				}
				if kind == Date {
					return nil, failf("The conditions on %s in the %s aren't dates, so a period can't change them.", t.Column, t.Place)
				}
				return nil, failf("%s holds %s, and the conditions on %s in the %s hold %s.", v.filterName(), kindWords[kind], t.Column, t.Place, kindWords[t.Kind])
			}
			if used[key] {
				return nil, failf("Two filter values are for the conditions on %s in the %s.", t.Column, t.Place)
			}
			used[key] = true
			if kind == Grain && !slices.Contains(t.Units, v.Grain) {
				return nil, failf("%s can't show %s by %s in the %s, because the %s has only days there, with no time. Choose day, or longer.", v.filterName(), t.Column, v.Grain, t.Place, word)
			}
			uses = append(uses, use{value: v, target: t, kind: kind, hasKind: hasKind, from: from, to: to})
		}
	}
	return uses, nil
}

// placeholder is how SQL refers to its nth parameter, counted from 1.
func (d Dialect) placeholder(n int) string {
	switch d {
	case BigQuery:
		return "@" + bigquery.ParamName(n)
	case ClickHouse:
		return clickhouse.Placeholder(n)
	}
	return fmt.Sprintf("$%d", n)
}

// anyOf is the condition that a column has one of a list's values.
func (d Dialect) anyOf() string {
	switch d {
	case BigQuery:
		return "%s IN UNNEST(%s)"
	case ClickHouse:
		return "%s IN %s"
	}
	return "%s = ANY(%s)"
}

// noneOf is the condition that a column has none of a list's values.
func (d Dialect) noneOf() string {
	switch d {
	case BigQuery:
		return "%s NOT IN UNNEST(%s)"
	case ClickHouse:
		return "%s NOT IN %s"
	}
	return "%s <> ALL(%s)"
}

// reads reports whether sql can still be read.
func (d Dialect) reads(sql string) bool {
	switch d {
	case BigQuery:
		_, err := googlesql.Parse(sql)
		return err == nil
	case ClickHouse:
		_, err := clickhousesql.Read(clickhouse.WithTypes(sql, func(int) string { return "String" }))
		return err == nil
	}
	_, err := pgquery.Parse(sql)
	return err == nil
}

// typeFor is what type to send a value as, for a target in GoogleSQL. It's
// Unknown for a time in a column that could hold more than one type of time.
func typeFor(p Param, t Target) source.Type {
	switch p.kind {
	case textList:
		return source.Text
	case boolean:
		return source.Bool
	case number:
		if t.typ != source.Unknown {
			return t.typ
		}
		// BigQuery compares either with a number of any type.
		if _, err := strconv.ParseInt(strings.TrimSpace(p.number), 10, 64); err == nil {
			return source.Int64
		}
		return source.Decimal
	}
	// A column that's only known from being compared with a date can also hold a
	// date and time, where a day still means its midnight. Anything more exact
	// needs the column's own type.
	if t.typ == source.Date && !t.sure && p.kind != date {
		return source.Unknown
	}
	return t.typ
}

// clickHouseTypeFor is typeFor for ClickHouse, which compares any two kinds of
// time without a word, so Glint never guesses which one a column holds.
func clickHouseTypeFor(p Param, t Target) source.Type {
	switch p.kind {
	case textList:
		if t.typ == source.UUID {
			return source.UUID
		}
		return source.Text
	case boolean:
		return source.Bool
	case number:
		return cmp.Or(t.typ, source.Number)
	}
	return t.typ
}

// unsureOf says how to find a target's type if any of its parameters, which
// start at first, still needs it.
func unsureOf(dialect Dialect, sql string, t Target, params []Param, first int) (Unsure, bool) {
	var u Unsure
	for i := first; i < len(params); i++ {
		if params[i].Type == source.Unknown {
			u.Params = append(u.Params, i)
		}
	}
	if len(u.Params) == 0 {
		return u, false
	}
	at := t.Conditions[0]
	if dialect == ClickHouse {
		// lower never takes a list, so ClickHouse says what it got, such as
		// Array(DateTime), without running anything.
		u.Ask = sql[:at.Start] + "(lower([" + t.Column + "]) = '')" + sql[at.End:]
		return u, true
	}
	for _, test := range []struct {
		typ       source.Type
		condition string
	}{
		{source.Date, "(UNIX_DATE(%[1]s) IS NULL)"},
		{source.Moment, "(UNIX_SECONDS(%[1]s) IS NULL)"},
		{source.Clock, "(DATETIME_DIFF(%[1]s, %[1]s, DAY) IS NULL)"},
	} {
		u.Tests = append(u.Tests, TypeTest{test.typ, sql[:at.Start] + fmt.Sprintf(test.condition, t.Column) + sql[at.End:]})
	}
	return u, true
}

// Check refuses a value that can't be a condition, before any SQL changes.
func (v Value) Check() error {
	name := v.filterName()
	switch {
	case v.Any:
	case v.Grain != "":
		if !slices.Contains(grainUnits, v.Grain) {
			return failf("%s needs a unit of time, from second to year.", name)
		}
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

// Edges are when a period starts and ends on t's column, as times on loc's
// clock such as 2026-03-01T00:00:00: from is in the period, and to isn't. An
// open end is empty. tables must be what was given to Find.
func (t Target) Edges(r Range, tables Tables, now time.Time, loc *time.Location) (from, to string, err error) {
	first, last, err := r.resolve(now, loc)
	if err != nil {
		return "", "", err
	}
	typ := t.typ
	if t.Source != nil {
		// BigQuery's names for these differ only in their capitals.
		if name := strings.ToLower(tables[t.Source.Table][t.Source.Column]); name == "date" {
			typ = source.Date
		} else if isTimeType(name) || name == "datetime" {
			typ = source.Moment
		}
	}
	// day is whether e includes or leaves out a whole day. In a column of
	// times, a date stands for its midnight.
	edge := func(e *end, day, second bool) string {
		at := e.param.t
		if e.param.kind == moment {
			at = at.In(loc)
		}
		switch {
		case typ == source.Date || (typ == source.Unknown && e.param.kind == date):
			y, m, d := at.Date()
			at = time.Date(y, m, d, 0, 0, 0, 0, time.UTC)
			if day {
				at = at.AddDate(0, 0, 1)
			}
		case second && e.param.kind != date:
			// Up to and including 23:59:59 is all of the day.
			at = at.Add(time.Second)
		}
		return at.Format("2006-01-02T15:04:05")
	}
	if first != nil {
		from = edge(first, !first.inclusive, false)
	}
	if last != nil {
		to = edge(last, last.inclusive, last.inclusive)
	}
	return from, to, nil
}

func (r Relative) resolve(now time.Time, loc *time.Location) (*end, *end, error) {
	now = now.In(loc)
	if r.Kind == Last {
		if r.Count < 1 || r.Count > 10000 {
			return nil, nil, failf("Choose a number of %ss between 1 and 10,000.", r.Unit)
		}
		var from time.Time
		switch r.Unit {
		case Day:
			from = now.AddDate(0, 0, -r.Count)
		case Week:
			from = now.AddDate(0, 0, -7*r.Count)
		case Month:
			from = monthsBefore(now, r.Count)
		case Quarter:
			from = monthsBefore(now, 3*r.Count)
		case Year:
			from = monthsBefore(now, 12*r.Count)
		default:
			return nil, nil, failf("Choose a unit of time.")
		}
		return &end{param: Param{kind: moment, t: from}, inclusive: true}, nil, nil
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

// monthsBefore is the same day and time n months before t. In a month without
// that day, it's the last one, as in databases: 3 months before December 31 is
// September 30, where AddDate gives October 1.
func monthsBefore(t time.Time, n int) time.Time {
	y, m, d := t.Date()
	month := time.Month(int(m) - n)
	// Day 0 of a month is the last day of the one before.
	last := time.Date(y, month+1, 0, 0, 0, 0, 0, time.UTC).Day()
	return time.Date(y, month, min(d, last), t.Hour(), t.Minute(), t.Second(), t.Nanosecond(), t.Location())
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

// Format writes the parameter for a column of a type, or for a text list, of
// its elements' type. Dates and clock times are in loc.
func (p Param) Format(typ source.Type, loc *time.Location) (source.Value, error) {
	switch p.kind {
	case textList:
		for _, v := range p.list {
			if err := p.checkText(typ, v); err != nil {
				return source.Value{}, err
			}
		}
		return source.Value{List: p.list}, nil
	case number:
		text, err := p.formatNumber(typ, p.number)
		return source.Value{Text: text}, err
	case boolean:
		if typ != source.Bool {
			return source.Value{}, failf("%s is true or false, and its column holds something else.", p.filter)
		}
		return source.Value{Text: strconv.FormatBool(p.boolean)}, nil
	}
	wall := p.t
	if p.kind == moment {
		wall = p.t.In(loc)
	}
	switch typ {
	case source.Date:
		return source.Value{Text: wall.Format(time.DateOnly)}, nil
	case source.Clock:
		return source.Value{Text: wall.Format("2006-01-02 15:04:05.999999")}, nil
	case source.Moment:
		at := p.t
		if p.kind != moment {
			at = time.Date(wall.Year(), wall.Month(), wall.Day(), wall.Hour(), wall.Minute(), wall.Second(), wall.Nanosecond(), loc)
		}
		return source.Value{Text: at.Format("2006-01-02 15:04:05.999999Z07:00")}, nil
	}
	return source.Value{}, failf("Glint can only filter dates and times, and one of the filtered columns holds something else.")
}

// checkText checks one value of a text list, whose column can hold text, an
// ID, or a number. The database checks other types, such as enums.
func (p Param) checkText(typ source.Type, v string) error {
	switch typ {
	case source.Text, source.Unknown:
		return nil
	case source.UUID:
		if !uuidPattern.MatchString(v) {
			return failf("%s is for IDs, and “%s” isn't one.", p.filter, v)
		}
		return nil
	}
	_, err := p.formatNumber(typ, v)
	return err
}

// decimal is a number as people write it: 12, -3.5, .5, or 1e6.
var decimal = regexp.MustCompile(`^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$`)

var uuidPattern = regexp.MustCompile(`^\{?[0-9a-fA-F]{8}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{12}\}?$`)

// formatNumber checks a number against the column's type, and writes it as
// written. A column of another type, such as text, gets it as written.
func (p Param) formatNumber(typ source.Type, v string) (string, error) {
	v = strings.TrimSpace(v)
	bits := map[source.Type]int{source.Int16: 16, source.Int32: 32, source.Int64: 64}[typ]
	switch {
	case bits > 0:
		if _, err := strconv.ParseInt(v, 10, bits); err != nil {
			if !decimal.MatchString(v) {
				return "", failf("%s needs a number, and “%s” isn't one.", p.filter, v)
			}
			return "", failf("%s needs a whole number in its column's range, and “%s” isn't one.", p.filter, v)
		}
	case typ == source.Decimal, typ == source.Float32, typ == source.Float64, typ == source.Number:
		if !decimal.MatchString(v) {
			return "", failf("%s needs a number, and “%s” isn't one.", p.filter, v)
		}
	}
	return v, nil
}
