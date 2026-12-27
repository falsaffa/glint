package filters

import (
	"slices"
	"strings"

	ch "github.com/AfterShip/clickhouse-sql-parser/parser"

	"github.com/falsaffa/glint/backend/internal/clickhousesql"
	"github.com/falsaffa/glint/backend/internal/source"
)

// This file finds time grains in ClickHouse's SQL, by the same rules as grain.go
// does in Postgres's. Two things are different: the unit can be a function's
// name, as in toStartOfMonth(created_at), and a name that SELECT gives to a
// grain can be used in the rest of that SELECT, also in its conditions.

// startOf are the functions that give the start of each unit. They take any
// kind of date or time, and a time zone. Older versions refuse a Date32 in
// date_trunc, so a grain that was written with one of these stays one.
var startOf = map[Unit]string{
	Minute: "toStartOfMinute(", Hour: "toStartOfHour(", Day: "toStartOfDay(", Week: "toMonday(",
	Month: "toStartOfMonth(", Quarter: "toStartOfQuarter(", Year: "toStartOfYear(",
	// toStartOfSecond refuses a DateTime.
	Second: "date_trunc('second', ",
}

// clickHouseKeepsTime are functions that keep their argument's time of day.
var clickHouseKeepsTime = words(`max min any anylast any_value coalesce ifnull nullif assumenotnull tonullable tolowcardinality materialize identity
	todatetime todatetime64 todatetime32 todatetimeornull todatetimeorzero timestamp totimezone
	parsedatetimebesteffort parsedatetimebesteffortornull parsedatetime64besteffort parsedatetime64besteffortornull parsedatetime
	fromunixtimestamp from_unixtime fromunixtimestamp64milli
	addhours addminutes addseconds adddays addweeks addmonths addquarters addyears
	subtracthours subtractminutes subtractseconds subtractdays subtractweeks subtractmonths subtractquarters subtractyears
	date_add dateadd date_sub datesub timestamp_add timestampadd timestamp_sub timestampsub`)

// clickHouseGrains finds the grains of one SELECT.
type clickHouseGrains struct {
	*clickHouseFinder
	found []truncation
	// calls are those in found, in the same order.
	calls []*ch.FunctionExpr
	seen  map[*ch.FunctionExpr]bool
	// plain has those that stand by themselves, and whether they're made a date.
	plain map[*ch.FunctionExpr]bool
	// inside are those whose name is used where another unit would change more
	// than how rows are grouped.
	inside map[*ch.FunctionExpr]bool
	// followed are what names are given to that names has read, and starting is
	// startsInside's answer for them. Without these, names given to other names
	// would be read over and over.
	followed, starting map[ch.Expr]bool
	// lost is whether one wasn't where it should be in the SQL.
	lost bool
}

func (f *clickHouseFinder) grains(q *ch.SelectQuery, ons []clickHouseOn, sc clickHouseScope) {
	// WITH FILL's step is a unit too, so with another grain it would make up gaps.
	if f.fills {
		return
	}
	g := &clickHouseGrains{
		clickHouseFinder: f, seen: map[*ch.FunctionExpr]bool{}, plain: map[*ch.FunctionExpr]bool{}, inside: map[*ch.FunctionExpr]bool{},
		followed: map[ch.Expr]bool{}, starting: map[ch.Expr]bool{},
	}
	for _, item := range q.SelectItems {
		in := sc
		if item.Alias != nil {
			in = sc.within(item.Alias.Name)
		}
		g.root(in, item.Expr)
		for _, modifier := range item.Modifiers {
			g.visit(in, modifier)
		}
	}
	if q.GroupBy != nil {
		g.list(sc, q.GroupBy.Expr)
	}
	if q.OrderBy != nil {
		g.list(sc, q.OrderBy)
	}
	if q.LimitBy != nil {
		g.list(sc, q.LimitBy.ByExpr)
	}
	if q.Window != nil {
		g.visit(sc, q.Window)
	}
	// By a name, a condition would leave out other rows with another unit.
	var conditions []ch.Expr
	if q.Prewhere != nil {
		conditions = append(conditions, q.Prewhere.Expr)
	}
	if q.Where != nil {
		conditions = append(conditions, q.Where.Expr)
	}
	if q.Having != nil {
		conditions = append(conditions, q.Having.Expr)
	}
	if q.Qualify != nil {
		conditions = append(conditions, q.Qualify.Expr)
	}
	for _, on := range ons {
		conditions = append(conditions, on.clause.Expr)
	}
	for _, e := range conditions {
		g.names(sc, e, 0)
	}
	if g.lost {
		return
	}
	for i, call := range g.calls {
		days, plain := g.plain[call]
		t := &g.found[i]
		t.plain, t.days = t.plain && plain && !g.inside[call], t.days || days
	}
	f.targets = append(f.targets, grainTargets(sc.key, sc.place, g.found)...)
}

// within is sc for what a name is given to, where it still means the column.
func (s clickHouseScope) within(name string) clickHouseScope {
	s.inside = append(slices.Clone(s.inside), name)
	return s
}

// list reads each of the expressions in a clause, such as GROUP BY's, also
// inside parentheses, as in GROUPING SETS.
func (g *clickHouseGrains) list(sc clickHouseScope, e ch.Expr) {
	switch n := e.(type) {
	case nil:
	case *ch.ColumnExprList:
		if n != nil {
			for _, item := range n.Items {
				g.list(sc, item)
			}
		}
	case *ch.ParamExprList:
		g.list(sc, n.Items)
	case *ch.ColumnExpr:
		if n.Alias != nil {
			g.root(sc.within(n.Alias.Name), n.Expr)
		} else {
			g.list(sc, n.Expr)
		}
	case *ch.OrderByClause:
		for _, item := range n.Items {
			g.list(sc, item)
		}
	case *ch.OrderExpr:
		in := sc
		if n.Alias != nil {
			in = sc.within(n.Alias.Name)
		}
		g.root(in, n.Expr)
	default:
		g.root(sc, e)
	}
}

// root reads an expression that stands by itself, such as a column of the list.
func (g *clickHouseGrains) root(sc clickHouseScope, e ch.Expr) {
	call, days, in := g.start(sc, e)
	if call == nil {
		g.visit(sc, e)
		return
	}
	g.plain[call] = g.plain[call] || days
	g.visit(in, call)
}

// start is the call that gives the start of a unit that e is, perhaps by a name
// that SELECT gave it, with nothing around it but casts, or nil. A time zone
// counts as something else, since toTimeZone refuses the Date that a month is.
// days is whether a cast makes it a date, and in is the scope that it's in.
func (g *clickHouseGrains) start(sc clickHouseScope, e ch.Expr) (call *ch.FunctionExpr, days bool, in clickHouseScope) {
	none := func() (*ch.FunctionExpr, bool, clickHouseScope) { return nil, false, sc }
	for {
		e = clickhousesql.Bare(e)
		if names := namesOf(e); names != nil {
			given, isGiven := sc.givenTo(names)
			// What's in WITH can be used in other SELECTs too.
			if !isGiven || given == nil || given == sc.with[names[0]] || len(sc.inside) >= maxNames {
				return none()
			}
			sc, e = sc.within(names[0]), given
			continue
		}
		var typ string
		switch n := e.(type) {
		case *ch.AliasExpr:
			name, ok := n.Alias.(*ch.Ident)
			if !ok {
				return none()
			}
			sc, e = sc.within(name.Name), n.Expr
			continue
		case *ch.ColumnExpr:
			sc, e = sc.within(n.Alias.Name), n.Expr
			continue
		case *ch.CastExpr:
			e, typ = n.Expr, g.typeText(n.AsType)
		case *ch.BinaryOperation:
			if n.Operation != ch.TokenKindDash {
				return none()
			}
			e, typ = n.LeftExpr, g.typeText(n.RightExpr)
		case *ch.FunctionExpr:
			name, args := nameOf(n), argsOf(n)
			if isStart(name) {
				return n, days, sc
			}
			if len(args) == 0 || slices.ContainsFunc(args[1:], func(arg ch.Expr) bool { return !isClickHouseConstant(arg) }) {
				return none()
			}
			switch {
			case conversion(name) == source.Date:
				days = true
			case conversion(name) == source.Moment, name == "tostring", name == "assumenotnull", name == "tonullable", name == "materialize":
			default:
				return none()
			}
			e = args[0]
			continue
		default:
			return none()
		}
		switch side := sideOfClickHouse(typ); {
		case side.typ == source.Date:
			days = true
		case side.typ == source.Moment, clickhousesql.ShortType(typ) == "string":
		default:
			return none()
		}
	}
}

// isStart reports whether a function gives the start of a unit.
func isStart(name string) bool {
	return name == "date_trunc" || name == "datetrunc" || name == "tomonday" || strings.HasPrefix(name, "tostartof")
}

// visit finds the calls in e that give the start of a unit.
func (g *clickHouseGrains) visit(sc clickHouseScope, e ch.Expr) {
	clickhousesql.Walk(e, func(e ch.Expr) bool {
		switch n := e.(type) {
		case *ch.SelectQuery, *ch.Path:
			return false
		case *ch.ColumnExpr:
			if n.Alias != nil {
				g.visit(sc.within(n.Alias.Name), n.Expr)
				return false
			}
		case *ch.AliasExpr:
			if name, ok := n.Alias.(*ch.Ident); ok {
				g.visit(sc.within(name.Name), n.Expr)
				return false
			}
		case *ch.WindowExpr:
			if n.PartitionBy != nil {
				g.list(sc, n.PartitionBy.Expr)
			}
			if n.OrderBy != nil {
				g.list(sc, n.OrderBy)
			}
			return false
		case *ch.Ident:
			g.used(sc, n, 0)
			return false
		case *ch.FunctionExpr:
			g.call(sc, n)
			for _, arg := range everyArg(n) {
				g.visit(sc, arg)
			}
			return false
		}
		return true
	})
}

// everyArg are a call's arguments, also the first ones of quantile(0.9)(ms).
func everyArg(call *ch.FunctionExpr) []ch.Expr {
	args := argsOf(call)
	if call.Params != nil && call.Params.ColumnArgList != nil && call.Params.Items != nil {
		args = append(slices.Clone(call.Params.Items.Items), args...)
	}
	return args
}

// call adds a call to those found, if it gives the start of a unit.
func (g *clickHouseGrains) call(sc clickHouseScope, call *ch.FunctionExpr) {
	if g.seen[call] || !isStart(nameOf(call)) {
		return
	}
	g.seen[call] = true
	if t, ok := g.truncated(sc, call); ok {
		g.found, g.calls = append(g.found, t), append(g.calls, call)
	}
}

// used notes that a name is used inside something else, or in a condition. What
// it's given to can use other names.
func (g *clickHouseGrains) used(sc clickHouseScope, name *ch.Ident, depth int) {
	names := namesOf(name)
	if names == nil || depth > maxNames {
		return
	}
	if e, ok := sc.givenTo(names); ok && e != nil && !g.followed[e] {
		g.followed[e] = true
		g.names(sc.within(name.Name), e, depth+1)
	}
}

// names is used for each of the names in e, and notes the calls in what they're
// given to.
func (g *clickHouseGrains) names(sc clickHouseScope, e ch.Expr, depth int) {
	clickhousesql.Walk(e, func(e ch.Expr) bool {
		switch n := e.(type) {
		case *ch.SelectQuery, *ch.Path:
			return false
		case *ch.Ident:
			g.used(sc, n, depth)
			return false
		case *ch.FunctionExpr:
			if depth > 0 && isStart(nameOf(n)) {
				g.call(sc, n)
				g.inside[n] = true
			}
			for _, arg := range everyArg(n) {
				g.names(sc, arg, depth)
			}
			return false
		}
		return true
	})
}

// truncated reads toStartOfMonth(created_at) or date_trunc('month', created_at),
// perhaps with a time zone.
func (g *clickHouseGrains) truncated(sc clickHouseScope, call *ch.FunctionExpr) (truncation, bool) {
	name, args := nameOf(call), argsOf(call)
	byName := name != "date_trunc" && name != "datetrunc"
	at := 0
	if !byName {
		at = 1
	}
	if len(args) <= at {
		return truncation{}, false
	}
	side, ok := g.column(sc, args[at])
	// Not the current time, which has no column, and not a column of text or numbers.
	if !ok || side.kind != timeType && side.kind != unknownType {
		return truncation{}, false
	}
	tokens, written, ok := g.written(call)
	if !ok || len(written) != len(args) || !clickhousesql.Same(g.textOf(written[at]), args[at]) {
		g.lost = true
		return truncation{}, false
	}
	var c condition
	g.finish(&c, sc, clickhousesql.Condition{Expr: call, Tokens: tokens}, args[at], written[at])
	t := truncation{
		key: c.key, column: c.column, name: c.name, source: c.source, unit: c.span, written: c.written,
		days: g.onlyDays(sc, args[at]),
		// What's truncated already, such as to weeks, has nothing finer to give.
		plain: !g.startsInside(sc, args[at], 0),
	}
	unit, rest, ok := g.unitOf(name, args)
	if !ok {
		t.plain = false
		return t, true
	}
	t.grain, t.word = unit, string(unit)
	if unit == "" {
		t.word = name
		if len(args) > 1 {
			t.word += " " + strings.ToLower(g.textOf(written[1-at]))
		}
	}
	if !byName {
		t.unit = Span{Start: written[0][0].Start, End: written[0][len(written[0])-1].End}
		return t, true
	}
	t.args = c.column
	if rest > 0 {
		t.args = g.textOf(written[at]) + ", " + g.textOf(written[rest])
	}
	return t, true
}

// unitOf is the unit that a call gives the start of, or "" for one that Glint
// has no word for. zone is which argument is its time zone, or 0. It fails for
// arguments that Glint doesn't know.
func (g *clickHouseGrains) unitOf(name string, args []ch.Expr) (unit Unit, zone int, ok bool) {
	isText := func(i int) bool { _, ok := clickhousesql.Bare(args[i]).(*ch.StringLiteral); return ok }
	// more is where a time zone can be.
	more := 1
	switch name {
	case "date_trunc", "datetrunc":
		text, ok := clickhousesql.Bare(args[0]).(*ch.StringLiteral)
		if !ok {
			return "", 0, false
		}
		if u := Unit(strings.ToLower(g.text(text))); slices.Contains(grainUnits, u) {
			unit = u
		}
		more = 2
	case "tostartofsecond":
		unit = Second
	case "tostartofminute":
		unit = Minute
	case "tostartofhour":
		unit = Hour
	case "tostartofweek":
		unit, _, _ = g.truncation(name, args)
		more = 2
	case "tostartofinterval":
		if len(args) < 2 {
			return "", 0, false
		}
		var every relTime
		every, _, ok = moveBy(relTime{}, source.Unknown, 1, args[1])
		if ok && every.count == 1 {
			unit = every.unit
		} else if interval, isInterval := clickhousesql.Bare(args[1]).(*ch.IntervalExpr); isInterval && interval.Unit != nil {
			u := Unit(strings.TrimSuffix(strings.ToLower(interval.Unit.Name), "s"))
			if count, ok := countOf(interval.Expr); ok && count == 1 && slices.Contains(grainUnits, u) {
				unit = u
			}
		} else if !ok && !isClickHouseConstant(args[1]) {
			return "", 0, false
		}
		more = 2
	default:
		unit, _, _ = g.truncation(name, args)
	}
	switch {
	case len(args) <= more:
		if name == "tostartofweek" && len(args) == 2 && !isClickHouseConstant(args[1]) {
			return "", 0, false
		}
		return unit, 0, true
	case len(args) == more+1 && isText(more):
		return unit, more, true
	}
	return "", 0, false
}

// written are the tokens of a call, and of each of its arguments. In
// quantile(0.9)(ms), which isn't a grain, it would be the first ones.
func (g *clickHouseGrains) written(call *ch.FunctionExpr) (all []clickhousesql.Token, args [][]clickhousesql.Token, ok bool) {
	at, found := slices.BinarySearchFunc(g.Tokens, int(call.Name.NamePos), func(t clickhousesql.Token, at int) int { return t.Start - at })
	if !found || g.Tokens[at].Text != call.Name.Name || at+1 >= len(g.Tokens) || g.Tokens[at+1].Text != "(" {
		return nil, nil, false
	}
	depth, start := 0, at+2
	for i := at + 1; i < len(g.Tokens); i++ {
		t := g.Tokens[i]
		depth += t.Nesting()
		if depth == 1 && t.Text == "," || depth == 0 {
			if i == start {
				return nil, nil, false
			}
			args = append(args, g.Tokens[start:i])
			start = i + 1
		}
		if depth == 0 {
			return g.Tokens[at : i+1], args, true
		}
	}
	return nil, nil, false
}

func (f *clickHouseFinder) textOf(tokens []clickhousesql.Token) string {
	return f.SQL[tokens[0].Start:tokens[len(tokens)-1].End]
}

// startsInside reports whether e has the start of a unit in it, also by a name.
func (g *clickHouseGrains) startsInside(sc clickHouseScope, e ch.Expr, depth int) bool {
	found := false
	clickhousesql.Walk(e, func(e ch.Expr) bool {
		switch n := e.(type) {
		case *ch.Path:
			return false
		case *ch.Ident:
			if given, ok := sc.givenTo([]string{n.Name}); ok && given != nil && depth < maxNames {
				starts, known := g.starting[given]
				if !known {
					starts = g.startsInside(sc.within(n.Name), given, depth+1)
					g.starting[given] = starts
				}
				found = found || starts
			}
		case *ch.FunctionExpr:
			found = found || isStart(nameOf(n))
			for _, arg := range everyArg(n) {
				found = found || g.startsInside(sc, arg, depth)
			}
			return false
		}
		return !found
	})
	return found
}

// onlyDays reports whether a column side has days with no time: a date column,
// or something that makes a date. A function that Glint doesn't know counts,
// since it could.
func (g *clickHouseGrains) onlyDays(sc clickHouseScope, e ch.Expr) bool {
	e = clickhousesql.Bare(e)
	if names := namesOf(e); names != nil {
		if given, ok := sc.givenTo(names); ok {
			return given != nil && len(sc.inside) < maxNames && g.onlyDays(sc.within(names[0]), given)
		}
		_, typ, ok := sc.resolve(names)
		return ok && TimeType(typ) == source.Date
	}
	switch n := e.(type) {
	case *ch.CastExpr:
		return TimeType(g.typeText(n.AsType)) == source.Date || g.onlyDays(sc, n.Expr)
	case *ch.BinaryOperation:
		return n.Operation == ch.TokenKindDash && TimeType(g.typeText(n.RightExpr)) == source.Date || g.onlyDays(sc, n.LeftExpr)
	case *ch.FunctionExpr:
		return !clickHouseKeepsTime[nameOf(n)] || slices.ContainsFunc(valuesOf(n), func(arg ch.Expr) bool {
			return !isClickHouseConstant(arg) && g.onlyDays(sc, arg)
		})
	}
	return false
}
