package filters

import (
	"cmp"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/falsaffa/glint/backend/internal/source"
)

// condition is one comparison of a column with a value.
type condition struct {
	span   Span
	column string // as written
	name   string // the column's own name
	key    string // the column side, normalized
	// op has the column on the left: =, <>, <, <=, >, >=, between, in, not in,
	// or is, for true/false tests.
	op      string
	kind    Kind
	values  []value  // for dates
	lits    []string // for text and numbers, as written
	boolean BoolValue
	written string
	source  *Source
	// typ is the column side's type, when it's known. Only GoogleSQL needs it:
	// Postgres says what type each parameter is.
	typ source.Type
	// sure is false when typ is only a guess from the values.
	sure bool
	// wrap is a function to put the column side in before comparing it. Only
	// ClickHouse needs it.
	wrap string
}

var flipped = map[string]string{"=": "=", "<>": "<>", "<": ">", "<=": ">=", ">": "<", ">=": "<="}

// The comparisons each kind offers. Dates keep their own rules, in readValues.
var kindOps = map[Kind]map[string]bool{
	Text:    {"=": true, "<>": true, "in": true, "not in": true},
	Number:  {"=": true, "<>": true, "<": true, "<=": true, ">": true, ">=": true, "between": true, "in": true},
	Boolean: {"=": true, "<>": true},
}

// operand is the value side of a condition, read both as a time and as a constant.
type operand struct {
	time value
	// literal is nil for what isn't a constant.
	literal *literal
}

// readValues reads a condition's values and works out its kind: from the
// column's type when the schema says, and otherwise from the values.
func readValues(c *condition, col columnKind, operands []operand) bool {
	if (col == timeType || col == unknownType) && c.op != "<>" && c.op != "in" && c.op != "not in" {
		var values []value
		for _, o := range operands {
			v := o.time
			if v.kind == notTime || (v.kind == plainString && col != timeType) {
				values = nil
				break
			}
			values = append(values, v)
		}
		if values != nil {
			c.kind, c.values = Date, values
			return true
		}
	}
	if col == timeType {
		return false
	}
	for _, o := range operands {
		if o.literal == nil {
			return false
		}
		kind, text, ok := literalKind(*o.literal, col)
		if !ok || (c.kind != "" && kind != c.kind) {
			return false
		}
		c.kind = kind
		c.lits = append(c.lits, text)
	}
	if !kindOps[c.kind][c.op] {
		return false
	}
	if c.kind == Boolean {
		c.boolean = BoolValue{Value: (c.lits[0] == "true") == (c.op == "=")}
	}
	return true
}

// literal is a constant in the SQL, and what kind of value it is by itself.
type literal struct {
	kind Kind
	text string
}

// literalKind decides a constant's kind, with the column's type first when
// it's known. It fails when Postgres wouldn't compare the two.
func literalKind(lit literal, col columnKind) (Kind, string, bool) {
	switch col {
	case textType:
		return Text, lit.text, lit.kind == Text
	case numberType:
		return Number, lit.text, lit.kind == Number || (lit.kind == Text && isNumber(lit.text))
	case boolType:
		b, ok := readBool(lit.text)
		return Boolean, strconv.FormatBool(b), ok && lit.kind != Number
	case unknownType:
		return lit.kind, lit.text, true
	}
	return "", "", false
}

func isNumber(s string) bool {
	_, err := strconv.ParseFloat(strings.TrimSpace(s), 64)
	return err == nil
}

// readBool reads true and false as Postgres does, in any case.
func readBool(s string) (bool, bool) {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "true", "t", "yes", "y", "on", "1":
		return true, true
	case "false", "f", "no", "n", "off", "0":
		return false, true
	}
	return false, false
}

type columnKind int

const (
	unknownType columnKind = iota
	timeType
	textType
	numberType
	boolType
	// otherType is a type no filter works with, such as jsonb.
	otherType
)

type valueKind int

const (
	notTime valueKind = iota
	// plainString is a string that doesn't read as a time, which counts only
	// when the column is known to hold times.
	plainString
	absolute
	relative
	// timeExpr is a time Glint can't put into words.
	timeExpr
)

type value struct {
	kind  valueKind
	bound string // for absolute: a date or time, normalized
	rel   relTime
}

// relTime is the current time, perhaps truncated, plus perhaps an interval.
type relTime struct {
	trunc  Unit // or "" if not truncated
	count  int  // signed
	unit   Unit // or "" for no interval
	odd    bool // something that doesn't fit, such as date_trunc('hour', …)
	offset bool // whether an interval was added
}

var timePattern = regexp.MustCompile(`^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?))?\s*(Z|[+-]\d{1,2}(?::?\d{2})?)?$`)

// parseTime reads an ISO date or time, as Glint writes it back: 2026-01-01,
// 2026-01-01T09:00:00, or 2026-01-01T09:00:00+02:00.
func parseTime(s string) (string, bool) {
	m := timePattern.FindStringSubmatch(strings.TrimSpace(s))
	if m == nil {
		return "", false
	}
	if _, err := time.Parse(time.DateOnly, m[1]); err != nil {
		return "", false
	}
	out := m[1]
	if m[2] == "" {
		if m[3] != "" {
			return "", false
		}
		return out, true
	}
	clock := m[2]
	if len(clock) == 5 {
		clock += ":00"
	}
	if _, err := time.Parse("15:04:05", clock[:8]); err != nil {
		return "", false
	}
	out += "T" + clock
	switch zone := m[3]; {
	case zone == "":
	case zone == "Z":
		out += "Z"
	default:
		hours, minutes, _ := strings.Cut(zone[1:], ":")
		if len(hours) > 2 && minutes == "" {
			hours, minutes = hours[:len(hours)-2], hours[len(hours)-2:]
		}
		out += fmt.Sprintf("%s%02s:%02s", zone[:1], hours, cmp.Or(minutes, "00"))
	}
	return out, true
}

// side is one end of a period as written.
type side struct {
	v         value
	inclusive bool
}

// written puts a target's conditions into a period, if they fit one.
func written(g []condition) *Range {
	var lower, upper *side
	set := func(dst **side, v value, inclusive bool) bool {
		if *dst != nil {
			return false
		}
		*dst = &side{v, inclusive}
		return true
	}
	for _, c := range g {
		for _, v := range c.values {
			if v.kind != absolute && v.kind != relative {
				return nil
			}
		}
		ok := true
		switch c.op {
		case ">=":
			ok = set(&lower, c.values[0], true)
		case ">":
			ok = set(&lower, c.values[0], false)
		case "<":
			ok = set(&upper, c.values[0], false)
		case "<=":
			ok = set(&upper, c.values[0], true)
		case "between":
			ok = set(&lower, c.values[0], true) && set(&upper, c.values[1], true)
		case "=":
			ok = len(g) == 1 && set(&lower, c.values[0], true) && set(&upper, c.values[0], true)
		}
		if !ok {
			return nil
		}
	}

	allAbsolute := (lower == nil || lower.v.kind == absolute) && (upper == nil || upper.v.kind == absolute)
	if allAbsolute {
		r := &Range{}
		if lower != nil {
			r.From = &Bound{Value: lower.v.bound, Inclusive: lower.inclusive}
		}
		if upper != nil {
			r.To = &Bound{Value: upper.v.bound, Inclusive: upper.inclusive}
		}
		return r
	}
	if lower == nil || lower.v.kind != relative || !lower.inclusive || lower.v.rel.odd {
		return nil
	}
	lo := lower.v.rel
	switch {
	// >= now() - interval '30 days'
	case upper == nil && lo.trunc == "" && lo.offset && lo.count < 0:
		return &Range{Relative: &Relative{Kind: Last, Count: -lo.count, Unit: lo.unit}}
	// >= date_trunc('month', now()), perhaps with < date_trunc('month', now()) + interval '1 month'
	case lo.trunc != "" && !lo.offset:
		if upper == nil {
			return &Range{Relative: &Relative{Kind: This, Unit: lo.trunc}}
		}
		up := upper.v.rel
		if upper.v.kind == relative && !upper.inclusive && up.trunc == lo.trunc && up.offset && isOneUnit(up.count, up.unit, lo.trunc) {
			return &Range{Relative: &Relative{Kind: This, Unit: lo.trunc}}
		}
	// >= date_trunc('month', now()) - interval '1 month' AND < date_trunc('month', now())
	case lo.trunc != "" && lo.offset && upper != nil && upper.v.kind == relative && !upper.inclusive:
		up := upper.v.rel
		if up.trunc == lo.trunc && !up.offset && isOneUnit(-lo.count, lo.unit, lo.trunc) {
			return &Range{Relative: &Relative{Kind: Previous, Unit: lo.trunc}}
		}
	}
	return nil
}

// writtenText puts a text target's conditions into a list of values: one =
// or IN, or any number of <> and NOT IN, which together leave out each value.
func writtenText(g []condition) *TextValues {
	negated := g[0].op == "<>" || g[0].op == "not in"
	if !negated && len(g) > 1 {
		return nil
	}
	out := &TextValues{Negated: negated}
	for _, c := range g {
		if (c.op == "<>" || c.op == "not in") != negated {
			return nil
		}
		out.Values = append(out.Values, c.lits...)
	}
	return out
}

// writtenNumber puts a number target's conditions into a range, if they fit one.
func writtenNumber(g []condition) *NumberRange {
	r := &NumberRange{}
	set := func(dst **NumberBound, value string, inclusive bool) bool {
		if *dst != nil {
			return false
		}
		*dst = &NumberBound{Value: value, Inclusive: inclusive}
		return true
	}
	for _, c := range g {
		ok := false
		switch c.op {
		case ">=":
			ok = set(&r.From, c.lits[0], true)
		case ">":
			ok = set(&r.From, c.lits[0], false)
		case "<=":
			ok = set(&r.To, c.lits[0], true)
		case "<":
			ok = set(&r.To, c.lits[0], false)
		case "between":
			ok = set(&r.From, c.lits[0], true) && set(&r.To, c.lits[1], true)
		case "=":
			ok = len(g) == 1 && set(&r.From, c.lits[0], true) && set(&r.To, c.lits[0], true)
		}
		if !ok {
			return nil
		}
	}
	return r
}

func writtenBool(g []condition) *BoolValue {
	if len(g) != 1 {
		return nil
	}
	v := g[0].boolean
	return &v
}

// isOneUnit reports whether count units of unit make exactly one of want, such
// as 3 months making a quarter.
func isOneUnit(count int, unit, want Unit) bool {
	months := map[Unit]int{Month: 1, Quarter: 3, Year: 12}
	days := map[Unit]int{Day: 1, Week: 7}
	switch want {
	case Day, Week:
		return days[unit] != 0 && count*days[unit] == days[want]
	case Month, Year:
		return months[unit] != 0 && count*months[unit] == months[want]
	case Quarter:
		return months[unit] != 0 && count*months[unit] == 3
	}
	return false
}

// targetsOf groups a clause's conditions into targets, by column and kind.
func targetsOf(clause, place string, conditions []condition) []Target {
	var (
		groups  [][]condition
		targets []Target
	)
	for _, c := range conditions {
		i := slices.IndexFunc(groups, func(g []condition) bool { return g[0].key == c.key && g[0].kind == c.kind })
		if i < 0 {
			groups = append(groups, []condition{c})
		} else {
			groups[i] = append(groups[i], c)
			// Another condition can say more about the column.
			if first := &groups[i][0]; !first.sure && first.typ != source.Moment && c.typ != source.Unknown {
				first.typ = c.typ
			}
		}
	}
	keys := map[string]bool{}
	for _, g := range groups {
		key := clause + "/" + g[0].key
		// The same column with conditions of two kinds is two targets. The second gets its kind in its key.
		if keys[key] {
			key += "#" + string(g[0].kind)
		}
		keys[key] = true
		t := Target{Key: key, Place: place, Column: g[0].column, ColumnName: g[0].name, Kind: g[0].kind, Source: g[0].source, typ: g[0].typ, sure: g[0].sure, wrap: g[0].wrap}
		switch t.Kind {
		case Date:
			t.Written = written(g)
		case Text:
			t.WrittenText = writtenText(g)
		case Number:
			t.WrittenNumber = writtenNumber(g)
		case Boolean:
			t.WrittenBool = writtenBool(g)
		}
		var texts []string
		for _, c := range g {
			t.Conditions = append(t.Conditions, c.span)
			texts = append(texts, c.written)
		}
		t.WrittenSQL = strings.Join(texts, " AND ")
		targets = append(targets, t)
	}
	return targets
}
