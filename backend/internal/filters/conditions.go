package filters

import (
	"cmp"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	pg "github.com/pganalyze/pg_query_go/v6"
)

// condition is one comparison of a column with a time value.
type condition struct {
	span    Span
	column  string // as written
	name    string // the column's own name
	key     string // the column side, normalized
	op      string // =, <, <=, >, >=, or between, with the column on the left
	values  []value
	written string
}

// clause finds the targets in a WHERE, JOIN … ON, or HAVING.
func (f *finder) clause(sc scope, name, place string, node *pg.Node) {
	if node == nil {
		return
	}
	var groups [][]condition
	for _, part := range conjuncts(node) {
		c, ok := f.condition(sc, part)
		if !ok {
			continue
		}
		i := slices.IndexFunc(groups, func(g []condition) bool { return g[0].key == c.key })
		if i < 0 {
			groups = append(groups, []condition{c})
		} else {
			groups[i] = append(groups[i], c)
		}
	}
	for _, g := range groups {
		t := Target{
			Key: sc.key + "/" + name + "/" + g[0].key, Place: place, Column: g[0].column, ColumnName: g[0].name,
			Written: written(g),
		}
		var texts []string
		for _, c := range g {
			t.Conditions = append(t.Conditions, c.span)
			texts = append(texts, c.written)
		}
		t.WrittenSQL = strings.Join(texts, " AND ")
		f.targets = append(f.targets, t)
	}
}

// conjuncts are the conditions joined by AND at the top of a clause. Those
// inside OR, NOT, or CASE aren't, because changing them would change what the
// rest of the expression means.
func conjuncts(node *pg.Node) []*pg.Node {
	if b := node.GetBoolExpr(); b != nil && b.Boolop == pg.BoolExprType_AND_EXPR {
		var out []*pg.Node
		for _, arg := range b.Args {
			out = append(out, conjuncts(arg)...)
		}
		return out
	}
	return []*pg.Node{node}
}

var flipped = map[string]string{"=": "=", "<": ">", "<=": ">=", ">": "<", ">=": "<="}

func (f *finder) condition(sc scope, node *pg.Node) (condition, bool) {
	e := node.GetAExpr()
	if e == nil || len(e.Name) != 1 {
		return condition{}, false
	}
	c := condition{op: e.Name[0].GetString_().GetSval()}
	valueNodes := []*pg.Node{e.Rexpr}
	switch e.Kind {
	case pg.A_Expr_Kind_AEXPR_OP:
		if _, ok := flipped[c.op]; !ok {
			return condition{}, false
		}
	case pg.A_Expr_Kind_AEXPR_BETWEEN:
		c.op = "between"
		valueNodes = e.Rexpr.GetList().GetItems()
		if len(valueNodes) != 2 {
			return condition{}, false
		}
	default:
		return condition{}, false
	}

	span, ok := f.span(node, c.op == "between")
	if !ok {
		return condition{}, false
	}
	operator := f.tokenAt(int(e.Location))
	if operator < 0 {
		return condition{}, false
	}
	columnTokens := f.tokensIn(span.Start, int(f.tokens[operator].Start))

	col, ok := f.column(sc, e.Lexpr)
	c.name = columnName(e.Lexpr)
	if !ok && c.op != "between" {
		col, ok = f.column(sc, e.Rexpr)
		c.name = columnName(e.Rexpr)
		valueNodes = []*pg.Node{e.Lexpr}
		c.op = flipped[c.op]
		columnTokens = f.tokensIn(int(f.tokens[operator].End), span.End)
	}
	if !ok || col == otherType || len(columnTokens) == 0 {
		return condition{}, false
	}

	for _, n := range valueNodes {
		v := readValue(n)
		switch {
		case v.kind == notTime:
			return condition{}, false
		case v.kind == plainString && col != timeType:
			return condition{}, false
		}
		c.values = append(c.values, v)
	}

	c.span = span
	c.written = f.sql[span.Start:span.End]
	first, last := columnTokens[0], columnTokens[len(columnTokens)-1]
	c.column = f.sql[first.Start:last.End]
	var key []string
	for _, t := range columnTokens {
		text := f.sql[t.Start:t.End]
		if !strings.HasPrefix(text, `"`) && !strings.HasPrefix(text, "'") {
			text = strings.ToLower(text)
		}
		key = append(key, text)
	}
	c.key = strings.Join(key, " ")
	return c, true
}

// Tokens that end a condition when they aren't inside parentheses.
var endsCondition = map[pg.Token]bool{
	pg.Token_OR: true, pg.Token_ASCII_44: true, pg.Token_ASCII_59: true,
	pg.Token_GROUP_P: true, pg.Token_HAVING: true, pg.Token_WINDOW: true, pg.Token_ORDER: true,
	pg.Token_LIMIT: true, pg.Token_OFFSET: true, pg.Token_FETCH: true, pg.Token_FOR: true,
	pg.Token_UNION: true, pg.Token_INTERSECT: true, pg.Token_EXCEPT: true,
	pg.Token_JOIN: true, pg.Token_LEFT: true, pg.Token_RIGHT: true, pg.Token_INNER_P: true,
	pg.Token_FULL: true, pg.Token_CROSS: true, pg.Token_NATURAL: true, pg.Token_WHERE: true,
	pg.Token_RETURNING: true,
}

// span finds where a condition is in the SQL. The parse tree records where
// things start but not where they end, so span reads tokens from the condition's
// first one until something that can't be part of it. It fails rather than
// guess when that stops short of anything in the condition.
func (f *finder) span(node *pg.Node, between bool) (Span, bool) {
	locs := locations(node)
	if len(locs) == 0 {
		return Span{}, false
	}
	first, last := slices.Min(locs), slices.Max(locs)
	start := f.tokenAt(first)
	if start < 0 {
		return Span{}, false
	}
	end := -1
	depth := 0
	pendingAnd := between
	for i := start; i < len(f.tokens); i++ {
		t := f.tokens[i]
		stop := false
		switch {
		case t.Token == pg.Token_ASCII_40:
			depth++
		case t.Token == pg.Token_ASCII_41 && depth == 0:
			// A parenthesis opened before the first thing the parser located,
			// as in (created_at)::date, belongs to the condition.
			if int(t.Start) < last && start > 0 && f.tokens[start-1].Token == pg.Token_ASCII_40 {
				start--
			} else {
				stop = true
			}
		case t.Token == pg.Token_ASCII_41:
			depth--
		case depth > 0:
		case t.Token == pg.Token_AND:
			stop = !pendingAnd
			pendingAnd = false
		case endsCondition[t.Token]:
			stop = true
		}
		if stop {
			if int(t.Start) <= last {
				return Span{}, false
			}
			break
		}
		end = i
	}
	if end < 0 || int(f.tokens[end].End) <= last {
		return Span{}, false
	}
	return Span{Start: int(f.tokens[start].Start), End: int(f.tokens[end].End)}, true
}

// tokenAt is the index of the token that starts at byte at, or -1.
func (f *finder) tokenAt(at int) int {
	i, found := slices.BinarySearchFunc(f.tokens, at, func(t *pg.ScanToken, at int) int { return int(t.Start) - at })
	if !found {
		return -1
	}
	return i
}

// tokensIn lists the tokens between bytes start and end.
func (f *finder) tokensIn(start, end int) []*pg.ScanToken {
	var out []*pg.ScanToken
	for _, t := range f.tokens {
		if int(t.Start) >= start && int(t.End) <= end {
			out = append(out, t)
		}
	}
	return out
}

type columnKind int

const (
	unknownType columnKind = iota
	timeType
	otherType
)

// column reads the column side of a condition: a column, a cast of one, or a
// function of one and constants, such as date_trunc('day', created_at).
func (f *finder) column(sc scope, node *pg.Node) (columnKind, bool) {
	switch {
	case node.GetColumnRef() != nil:
		ref := node.GetColumnRef()
		for _, field := range ref.Fields {
			if field.GetAStar() != nil {
				return 0, false
			}
		}
		return f.columnType(sc, ref), true
	case node.GetTypeCast() != nil:
		cast := node.GetTypeCast()
		if _, ok := f.column(sc, cast.Arg); !ok {
			return 0, false
		}
		if isTimeType(typeName(cast.TypeName)) {
			return timeType, true
		}
		return otherType, true
	case node.GetFuncCall() != nil:
		call := node.GetFuncCall()
		if call.Over != nil || call.AggFilter != nil || call.AggStar {
			return 0, false
		}
		kind, columns := unknownType, 0
		for _, arg := range call.Args {
			if arg.GetAConst() != nil {
				continue
			}
			k, ok := f.column(sc, arg)
			if !ok {
				return 0, false
			}
			kind = k
			columns++
		}
		if columns != 1 {
			return 0, false
		}
		switch funcName(call) {
		case "date_trunc", "date", "timezone":
			return timeType, true
		}
		return kind, true
	}
	return 0, false
}

// columnName is the name of the column in a column side, such as created_at in
// date_trunc('day', o.created_at).
func columnName(node *pg.Node) string {
	name := ""
	walk(node.ProtoReflect(), func(m message) bool {
		if ref, ok := m.Interface().(*pg.ColumnRef); ok && name == "" {
			name = ref.Fields[len(ref.Fields)-1].GetString_().GetSval()
		}
		return name == ""
	})
	return name
}

// columnType looks a column up in the synced schema, through the FROM clause.
func (f *finder) columnType(sc scope, ref *pg.ColumnRef) columnKind {
	var names []string
	for _, field := range ref.Fields {
		names = append(names, field.GetString_().GetSval())
	}
	col := names[len(names)-1]
	var found []string
	for _, rv := range sc.tables {
		switch len(names) {
		case 1:
		case 2:
			name := rv.GetAlias().GetAliasname()
			if name == "" {
				name = rv.Relname
			}
			if name != names[0] {
				continue
			}
		case 3:
			if rv.Schemaname != names[0] || rv.Relname != names[1] {
				continue
			}
		default:
			return unknownType
		}
		columns, known := f.lookup(sc, rv)
		if !known {
			return unknownType
		}
		if typ, ok := columns[col]; ok {
			found = append(found, typ)
		}
	}
	if len(found) != 1 {
		return unknownType
	}
	if isTimeType(found[0]) {
		return timeType
	}
	return otherType
}

func (f *finder) lookup(sc scope, rv *pg.RangeVar) (map[string]string, bool) {
	if rv.Schemaname == "" && sc.ctes[rv.Relname] {
		return nil, false
	}
	if rv.Schemaname != "" {
		columns, ok := f.tables[Table{rv.Schemaname, rv.Relname}]
		return columns, ok
	}
	if columns, ok := f.tables[Table{"public", rv.Relname}]; ok {
		return columns, true
	}
	var match map[string]string
	for t, columns := range f.tables {
		if t.Name == rv.Relname {
			if match != nil {
				return nil, false
			}
			match = columns
		}
	}
	return match, match != nil
}

func isTimeType(t string) bool {
	return t == "date" || strings.HasPrefix(t, "timestamp")
}

func typeName(t *pg.TypeName) string {
	if t == nil || len(t.Names) == 0 {
		return ""
	}
	return t.Names[len(t.Names)-1].GetString_().GetSval()
}

func funcName(call *pg.FuncCall) string {
	if len(call.Funcname) == 0 {
		return ""
	}
	return call.Funcname[len(call.Funcname)-1].GetString_().GetSval()
}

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

func readValue(node *pg.Node) value {
	if contains(node, func(m any) bool {
		switch m.(type) {
		case *pg.ColumnRef, *pg.SubLink, *pg.ParamRef, *pg.CaseExpr:
			return true
		}
		return false
	}) {
		return value{}
	}
	switch {
	case node.GetAConst() != nil:
		c := node.GetAConst()
		if c.GetSval() == nil {
			return value{}
		}
		if t, ok := parseTime(c.GetSval().Sval); ok {
			return value{kind: absolute, bound: t}
		}
		return value{kind: plainString}
	case node.GetTypeCast() != nil:
		cast := node.GetTypeCast()
		name := typeName(cast.TypeName)
		if !isTimeType(name) {
			if hasTimeAnchor(node) {
				return value{kind: timeExpr}
			}
			return value{}
		}
		if s := cast.Arg.GetAConst().GetSval(); s != nil {
			if t, ok := parseTime(s.Sval); ok {
				return value{kind: absolute, bound: t}
			}
			return value{kind: timeExpr}
		}
		if inner := readValue(cast.Arg); inner.kind == relative && name == "date" && inner.rel.trunc == "" && !inner.rel.offset {
			return value{kind: relative, rel: relTime{trunc: Day}}
		}
		return value{kind: timeExpr}
	}
	if rel, ok := readRelative(node); ok {
		return value{kind: relative, rel: rel}
	}
	if hasTimeAnchor(node) {
		return value{kind: timeExpr}
	}
	return value{}
}

// readRelative reads the forms of the current time that can be put into words.
func readRelative(node *pg.Node) (relTime, bool) {
	switch {
	case node.GetSqlvalueFunction() != nil:
		switch node.GetSqlvalueFunction().Op {
		case pg.SQLValueFunctionOp_SVFOP_CURRENT_DATE:
			return relTime{trunc: Day}, true
		case pg.SQLValueFunctionOp_SVFOP_CURRENT_TIMESTAMP, pg.SQLValueFunctionOp_SVFOP_CURRENT_TIMESTAMP_N,
			pg.SQLValueFunctionOp_SVFOP_LOCALTIMESTAMP, pg.SQLValueFunctionOp_SVFOP_LOCALTIMESTAMP_N:
			return relTime{}, true
		}
	case node.GetFuncCall() != nil:
		call := node.GetFuncCall()
		switch funcName(call) {
		case "now", "transaction_timestamp", "statement_timestamp", "clock_timestamp":
			return relTime{}, len(call.Args) == 0
		case "date_trunc":
			if len(call.Args) != 2 || call.Args[0].GetAConst().GetSval() == nil {
				return relTime{}, false
			}
			inner, ok := readRelative(call.Args[1])
			if !ok || inner.offset {
				return relTime{}, false
			}
			switch u := Unit(strings.ToLower(call.Args[0].GetAConst().GetSval().Sval)); u {
			case Day, Week, Month, Quarter, Year:
				return relTime{trunc: u}, true
			}
			return relTime{odd: true}, true
		}
	case node.GetAExpr() != nil:
		e := node.GetAExpr()
		if e.Kind != pg.A_Expr_Kind_AEXPR_OP || len(e.Name) != 1 {
			return relTime{}, false
		}
		sign := map[string]int{"+": 1, "-": -1}[e.Name[0].GetString_().GetSval()]
		if sign == 0 {
			return relTime{}, false
		}
		base, ok := readRelative(e.Lexpr)
		if !ok || base.offset {
			return relTime{}, false
		}
		count, unit, ok := readInterval(e.Rexpr, base.trunc != "")
		if !ok {
			return relTime{}, false
		}
		base.count, base.unit, base.offset = sign*count, unit, true
		return base, true
	}
	return relTime{}, false
}

var intervalPattern = regexp.MustCompile(`^\s*(\d+)\s*(day|week|month|year)s?\s*$`)

// readInterval reads '30 days', interval '1 month', '1 week'::interval, or,
// after a date, a whole number of days.
func readInterval(node *pg.Node, afterDate bool) (int, Unit, bool) {
	if c := node.GetAConst(); c != nil && c.GetIval() != nil && afterDate {
		return int(c.GetIval().Ival), Day, true
	}
	if cast := node.GetTypeCast(); cast != nil {
		if typeName(cast.TypeName) != "interval" || len(cast.TypeName.Typmods) > 0 {
			return 0, "", false
		}
		node = cast.Arg
	}
	s := node.GetAConst().GetSval()
	if s == nil {
		return 0, "", false
	}
	m := intervalPattern.FindStringSubmatch(strings.ToLower(s.Sval))
	if m == nil {
		return 0, "", false
	}
	n, err := strconv.Atoi(m[1])
	if err != nil {
		return 0, "", false
	}
	return n, Unit(m[2]), true
}

// hasTimeAnchor reports whether node holds the current time or a typed time.
func hasTimeAnchor(node *pg.Node) bool {
	return contains(node, func(m any) bool {
		switch n := m.(type) {
		case *pg.SQLValueFunction:
			_, ok := readRelative(&pg.Node{Node: &pg.Node_SqlvalueFunction{SqlvalueFunction: n}})
			return ok
		case *pg.FuncCall:
			switch funcName(n) {
			case "now", "transaction_timestamp", "statement_timestamp", "clock_timestamp":
				return true
			}
		case *pg.TypeCast:
			return isTimeType(typeName(n.TypeName))
		}
		return false
	})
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

// isOneUnit reports whether count units of unit make exactly one of want, such
// as 3 months making a quarter.
func isOneUnit(count int, unit, want Unit) bool {
	months := map[Unit]int{Month: 1, Year: 12}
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
