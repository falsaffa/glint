package filters

import (
	"cmp"
	"slices"
	"strings"

	pg "github.com/pganalyze/pg_query_go/v6"

	"github.com/falsaffa/glint/backend/internal/source"
)

// This file finds a query's time grains: the unit that a SELECT groups time
// by, as in date_trunc('month', created_at). clickhouse_grain.go does for
// ClickHouse. A grain isn't a condition, but
// it's a target like one, whose spans are its units. See
// docs/specs/20261225152618-time-grain.md.

// grainUnits are the units a time grain can be given, finest first. Every kind
// of database truncates to all of them. dayUnits are those that a day has.
var (
	grainUnits = []Unit{Second, Minute, Hour, Day, Week, Month, Quarter, Year}
	dayUnits   = grainUnits[slices.Index(grainUnits, Day):]
)

// unitWords is how each kind of SQL writes a unit to truncate to. Another
// database adds its own here. They're fixed words, since a unit can't be a
// parameter in GoogleSQL, where it's a keyword.
var unitWords = map[Dialect]map[Unit]string{
	Postgres: {
		Second: "'second'", Minute: "'minute'", Hour: "'hour'", Day: "'day'", Week: "'week'",
		Month: "'month'", Quarter: "'quarter'", Year: "'year'",
	},
	BigQuery: {
		// BigQuery's own WEEK starts on Sunday.
		Second: "SECOND", Minute: "MINUTE", Hour: "HOUR", Day: "DAY", Week: "WEEK(MONDAY)",
		Month: "MONTH", Quarter: "QUARTER", Year: "YEAR",
	},
	ClickHouse: {
		Second: "'second'", Minute: "'minute'", Hour: "'hour'", Day: "'day'", Week: "'week'",
		Month: "'month'", Quarter: "'quarter'", Year: "'year'",
	},
}

// truncation is one date_trunc of a column.
type truncation struct {
	// key is the column side, normalized, and column is it as written.
	key, column, name string
	source            *Source
	// unit is where the unit is, and word is the unit, written in one way.
	unit Span
	word string
	// grain is the unit, or "" for one Glint has no word for.
	grain Unit
	// written is the whole call.
	written string
	// args is what the call is given, for one whose unit is its function's name,
	// as in ClickHouse's toStartOfMonth(created_at). unit is then the whole call.
	args string
	// plain is whether nothing is around the call but a cast or a time zone, so
	// that another unit gives the same thing by that unit.
	plain bool
	// days is whether it has only days, with no time, since it's of a date or is
	// made one. By hour it would give days that look like hours.
	days bool
}

// grainTargets makes the targets of one SELECT's truncations. Those of one
// column are one target. Glint offers none for a column that's truncated to
// two units, or inside something else, where another unit could give a chart
// that's wrong without looking wrong.
func grainTargets(scopeKey, place string, found []truncation) []Target {
	slices.SortStableFunc(found, func(a, b truncation) int { return cmp.Compare(a.unit.Start, b.unit.Start) })
	var (
		order  []string
		groups = map[string][]truncation{}
	)
	for _, t := range found {
		group := groups[t.key]
		if len(group) > 0 && group[len(group)-1].unit == t.unit {
			continue
		}
		if len(group) == 0 {
			order = append(order, t.key)
		}
		groups[t.key] = append(group, t)
	}
	var targets []Target
	for _, key := range order {
		group := groups[key]
		first := group[0]
		if slices.ContainsFunc(group, func(t truncation) bool { return !t.plain || t.word != first.word }) {
			continue
		}
		target := Target{
			Key: scopeKey + "/grain/" + key, Place: place, Column: first.column, ColumnName: first.name,
			Kind: Grain, Source: first.source, WrittenGrain: first.grain, WrittenSQL: first.written, Units: grainUnits,
		}
		if slices.ContainsFunc(group, func(t truncation) bool { return t.days }) {
			target.Units = dayUnits
		}
		for _, t := range group {
			target.Conditions = append(target.Conditions, t.unit)
			target.args = append(target.args, t.args)
		}
		targets = append(targets, target)
	}
	return targets
}

// grains finds the time grains of one SELECT: in its list, GROUP BY, ORDER
// BY, and windows.
func (f *finder) grains(stmt *pg.SelectStmt, sc scope) {
	var (
		roots []*pg.Node
		// plain has the truncations that stand by themselves, and whether
		// they're made a date.
		plain = map[*pg.FuncCall]bool{}
	)
	// root is an expression that stands by itself, such as a column of the list.
	root := func(n *pg.Node) {
		if n == nil {
			return
		}
		roots = append(roots, n)
		if call, days := truncCall(n); call != nil {
			plain[call] = days
		}
	}
	window := func(w *pg.WindowDef) {
		for _, n := range w.PartitionClause {
			root(n)
		}
		for _, n := range w.OrderClause {
			root(n.GetSortBy().GetNode())
		}
	}
	for _, n := range stmt.TargetList {
		root(n.GetResTarget().GetVal())
	}
	for _, n := range stmt.DistinctClause {
		root(n)
	}
	for _, n := range stmt.GroupClause {
		root(n)
	}
	for _, n := range stmt.SortClause {
		root(n.GetSortBy().GetNode())
	}
	for _, n := range stmt.WindowClause {
		if w := n.GetWindowDef(); w != nil {
			window(w)
		}
	}

	var found []truncation
	seen := map[*pg.FuncCall]bool{}
	// The list grows as windows are found inside it.
	for i := 0; i < len(roots); i++ {
		walk(roots[i].ProtoReflect(), func(m message) bool {
			switch n := m.Interface().(type) {
			case *pg.SubLink, *pg.SelectStmt:
				return false
			case *pg.WindowDef:
				window(n)
				// Its parts are read as roots of their own.
				return false
			case *pg.FuncCall:
				if seen[n] {
					return false
				}
				seen[n] = true
				if t, ok := f.truncation(sc, n); ok {
					days, plain := plain[n]
					t.plain, t.days = t.plain && plain, t.days || days
					found = append(found, t)
				}
			}
			return true
		})
	}
	f.targets = append(f.targets, grainTargets(sc.key, sc.place, found)...)
}

// truncCall is the date_trunc that n is, with nothing around it but casts and
// time zones, or nil. days is whether a cast makes it a date. A cast that
// could cut it short, such as varchar(7), counts as something else around it.
func truncCall(n *pg.Node) (found *pg.FuncCall, days bool) {
	for n != nil {
		if cast := n.GetTypeCast(); cast != nil {
			switch name := typeName(cast.TypeName); {
			case isTimeType(name):
				days = days || name == "date"
			case (name == "text" || name == "varchar") && len(cast.TypeName.Typmods) == 0:
			default:
				return nil, false
			}
			n = cast.Arg
			continue
		}
		call := n.GetFuncCall()
		if call == nil || call.Over != nil || call.AggFilter != nil || call.AggDistinct || len(call.AggOrder) > 0 {
			return nil, false
		}
		switch name := funcName(call); {
		case name == "date_trunc":
			return call, days
		case name == "timezone" && len(call.Args) == 2 && call.Args[0].GetAConst() != nil:
			// created_at AT TIME ZONE 'UTC' is timezone('UTC', created_at).
			n = call.Args[1]
		case (name == "date" || name == "timestamp" || name == "timestamptz") && len(call.Args) == 1:
			days = days || name == "date"
			n = call.Args[0]
		default:
			return nil, false
		}
	}
	return nil, false
}

// keepsTime are functions that keep their argument's time of day.
var keepsTime = map[string]bool{
	"timezone": true, "to_timestamp": true, "timestamp": true, "timestamptz": true, "min": true, "max": true,
}

// onlyDays reports whether a column side has days with no time: a date column,
// or something that makes a date. A function that Glint doesn't know counts,
// since it could.
func (f *finder) onlyDays(sc scope, n *pg.Node) bool {
	switch {
	case n.GetColumnRef() != nil:
		_, _, typ, ok := f.resolve(sc, n.GetColumnRef())
		return ok && strings.EqualFold(typ, "date")
	case n.GetTypeCast() != nil:
		return typeName(n.GetTypeCast().TypeName) == "date" || f.onlyDays(sc, n.GetTypeCast().Arg)
	case n.GetFuncCall() != nil:
		call := n.GetFuncCall()
		return !keepsTime[funcName(call)] || slices.ContainsFunc(call.Args, func(arg *pg.Node) bool { return f.onlyDays(sc, arg) })
	}
	return false
}

// truncation reads date_trunc('month', created_at), perhaps with a time zone.
func (f *finder) truncation(sc scope, call *pg.FuncCall) (truncation, bool) {
	if funcName(call) != "date_trunc" || len(call.Args) < 2 || len(call.Args) > 3 ||
		call.Over != nil || call.AggFilter != nil || call.AggStar || call.AggDistinct || len(call.AggOrder) > 0 {
		return truncation{}, false
	}
	unit := call.Args[0].GetAConst()
	if unit == nil || unit.GetSval() == nil {
		return truncation{}, false
	}
	if len(call.Args) == 3 && call.Args[2].GetAConst().GetSval() == nil {
		return truncation{}, false
	}
	// Not the current time, which has no column, and not a column of text or numbers.
	kind, ok := f.column(sc, call.Args[1])
	if !ok || (kind != timeType && kind != unknownType) {
		return truncation{}, false
	}
	at := f.tokenAt(int(unit.Location))
	if at < 0 || f.tokens[at].Token != pg.Token_SCONST {
		return truncation{}, false
	}
	span, ok := f.span(call.Args[1], false)
	if !ok {
		return truncation{}, false
	}
	tokens := f.tokensIn(span.Start, span.End)
	written, ok := f.callText(call)
	if !ok || len(tokens) == 0 {
		return truncation{}, false
	}
	var c condition
	f.finish(&c, span, tokens)
	word := strings.ToLower(strings.TrimSpace(unit.GetSval().Sval))
	t := truncation{
		key: c.key, column: c.column, name: columnName(call.Args[1]), source: f.source(sc, call.Args[1]),
		unit: Span{Start: int(f.tokens[at].Start), End: int(f.tokens[at].End)}, word: word, written: written,
		days: f.onlyDays(sc, call.Args[1]),
		// What's truncated already, such as to weeks, has nothing finer to give.
		plain: !contains(call.Args[1], func(m any) bool {
			inner, ok := m.(*pg.FuncCall)
			return ok && funcName(inner) == "date_trunc"
		}),
	}
	if slices.Contains(grainUnits, Unit(word)) {
		t.grain = Unit(word)
	}
	return t, true
}

// callText is a function call as written, from its name to its closing parenthesis.
func (f *finder) callText(call *pg.FuncCall) (string, bool) {
	start := f.tokenAt(int(call.Location))
	if start < 0 {
		return "", false
	}
	depth := 0
	for i := start; i < len(f.tokens); i++ {
		switch f.tokens[i].Token {
		case pg.Token_ASCII_40:
			depth++
		case pg.Token_ASCII_41:
			depth--
			if depth == 0 {
				return f.sql[f.tokens[start].Start:f.tokens[i].End], true
			}
		}
	}
	return "", false
}

// googleTruncs are GoogleSQL's functions that truncate a date or time to a part.
var googleTruncs = map[string]bool{"DATE_TRUNC": true, "DATETIME_TRUNC": true, "TIMESTAMP_TRUNC": true}

// googleSameTime are functions that give the same time as another type, which
// can go around a truncation as a cast can.
var googleSameTime = map[string]bool{"DATE": true, "DATETIME": true, "TIMESTAMP": true}

// grains finds the time grains of one SELECT, as the finder for Postgres does.
func (f *googleFinder) grains(sel, orderBy *node, sc googleScope) {
	var (
		roots []*node
		plain = map[*node]bool{}
	)
	root := func(n *node) {
		roots = append(roots, n)
		if call, days := googleTruncCall(n); call != nil {
			plain[call] = days
		}
	}
	// first reads the expression that each of a list's items starts with.
	first := func(list *node) {
		if list == nil {
			return
		}
		for _, item := range list.Children {
			if len(item.Children) > 0 {
				root(item.Children[0])
			} else {
				root(item)
			}
		}
	}
	window := func(spec *node) {
		for _, c := range spec.Children {
			switch c.Kind {
			case "PartitionBy":
				for _, by := range c.Children {
					root(by)
				}
			case "OrderBy":
				first(c)
			}
		}
	}
	first(sel.Child("SelectList"))
	first(sel.Child("GroupBy"))
	first(orderBy)
	if named := sel.Child("WindowClause"); named != nil {
		root(named)
	}

	var found []truncation
	seen := map[*node]bool{}
	for i := 0; i < len(roots); i++ {
		roots[i].Walk(func(n *node) bool {
			switch {
			case n.Kind == "Query":
				return false
			case n.Kind == "WindowSpecification":
				window(n)
				return false
			case n.Kind == "FunctionCall" && !seen[n]:
				seen[n] = true
				if t, ok := f.truncation(sc, n); ok {
					days, plain := plain[n]
					t.plain, t.days = t.plain && plain, t.days || days
					found = append(found, t)
				}
			}
			return true
		})
	}
	f.targets = append(f.targets, grainTargets(sc.key, sc.place, found)...)
}

// googleTruncCall is the truncation that n is, with nothing around it but
// casts, or nil. days is whether one makes it a date. A cast that could cut it
// short, such as one with a FORMAT, counts as something else around it.
func googleTruncCall(n *node) (found *node, days bool) {
	for n != nil {
		switch {
		case n.Kind == "CastExpression":
			if len(n.Children) != 2 {
				return nil, false
			}
			switch strings.ToUpper(n.Children[1].Type) {
			case "DATE":
				days = true
			case "DATETIME", "TIMESTAMP", "STRING":
			default:
				return nil, false
			}
			n = n.Children[0]
		case n.Kind != "FunctionCall" || len(n.Children) < 2:
			return nil, false
		case googleTruncs[functionName(n)]:
			return n, days
		case googleSameTime[functionName(n)] && !slices.ContainsFunc(n.Children[2:], func(arg *node) bool { return !isConstant(arg) }):
			// DATE(TIMESTAMP_TRUNC(created_at, MONTH), 'Europe/Paris')
			days = days || functionName(n) == "DATE"
			n = n.Children[1]
		default:
			return nil, false
		}
	}
	return nil, false
}

// googleKeepsTime are functions that keep their argument's time of day.
var googleKeepsTime = map[string]bool{
	"DATETIME": true, "TIMESTAMP": true, "TIMESTAMP_SECONDS": true, "TIMESTAMP_MILLIS": true, "TIMESTAMP_MICROS": true,
	"MIN": true, "MAX": true, "COALESCE": true, "IFNULL": true,
}

// onlyDays reports whether a column side has days with no time, as the finder
// for Postgres does.
func (f *googleFinder) onlyDays(sc googleScope, n *node) bool {
	switch n.Kind {
	case "PathExpression":
		_, col, ok := sc.resolve(pathNames(n))
		return ok && strings.EqualFold(col.typ, "DATE")
	case "CastExpression":
		return strings.EqualFold(n.Children[1].Type, "DATE") || f.onlyDays(sc, n.Children[0])
	case "FunctionCall":
		return !googleKeepsTime[functionName(n)] || slices.ContainsFunc(n.Children[1:], func(arg *node) bool {
			return !isConstant(arg) && f.onlyDays(sc, arg)
		})
	}
	return true
}

// googleGrain is the unit that a date part is, or "" for one that Glint has no
// word for.
func googleGrain(part *node) Unit {
	if u := truncUnit(part); u != "" || part.Kind != "PathExpression" {
		return u
	}
	return map[string]Unit{"SECOND": Second, "MINUTE": Minute, "HOUR": Hour}[strings.ToUpper(pathNames(part)[0])]
}

// truncation reads DATE_TRUNC(created_at, MONTH), perhaps with a time zone.
func (f *googleFinder) truncation(sc googleScope, call *node) (truncation, bool) {
	if !googleTruncs[functionName(call)] || len(call.Children) < 3 || len(call.Children) > 4 || !isDatePart(call, 1) {
		return truncation{}, false
	}
	if len(call.Children) == 4 && !isConstant(call.Children[3]) {
		return truncation{}, false
	}
	column, part := call.Children[1], call.Children[2]
	side, ok := f.column(sc, column)
	if !ok || (side.kind != timeType && side.kind != unknownType) || fixed(column) {
		return truncation{}, false
	}
	var c condition
	f.finish(&c, sc, call, column)
	t := truncation{
		key: c.key, column: c.column, name: c.name, source: c.source,
		unit: Span{Start: part.Start, End: part.End}, word: f.canonical(part), grain: googleGrain(part), written: c.written,
		days: f.onlyDays(sc, column), plain: true,
	}
	// DATE_TRUNC takes times too, but BigQuery refuses an hour of a date. Unless
	// the SQL shows that the column has times, it's taken to have days.
	if functionName(call) == "DATE_TRUNC" && side.typ == source.Unknown && !slices.Contains([]Unit{Second, Minute, Hour}, t.grain) {
		t.days = true
	}
	column.Walk(func(n *node) bool {
		if n.Kind == "FunctionCall" && googleTruncs[functionName(n)] {
			t.plain = false
		}
		return true
	})
	return t, true
}
