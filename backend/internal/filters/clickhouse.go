package filters

import (
	"cmp"
	"fmt"
	"maps"
	"slices"
	"strconv"
	"strings"

	ch "github.com/AfterShip/clickhouse-sql-parser/parser"

	"github.com/falsaffa/glint/backend/internal/clickhousesql"
	"github.com/falsaffa/glint/backend/internal/source"
)

// This file finds filters in ClickHouse's SQL, by the same rules as walk.go and
// conditions.go do in Postgres's.

func findClickHouse(sql string, tables Tables) Result {
	q, err := clickhousesql.Read(sql)
	switch {
	case err != nil:
		return Result{Unreadable: "Glint couldn't read this SQL to look for filters: " + err.Error() + "."}
	case len(q.Statements) == 0:
		return Result{}
	case len(q.Statements) > 1:
		return Result{Unreadable: "Filters only work with a single statement."}
	}
	query, ok := q.Statements[0].(*ch.SelectQuery)
	if !ok {
		return Result{Unreadable: "Only SELECT queries can have filters."}
	}
	usesParams, fills := false, false
	clickhousesql.Walk(query, func(e ch.Expr) bool {
		switch n := e.(type) {
		case *ch.QueryParam, *ch.PlaceHolder, *ch.TypedPlaceholder:
			usesParams = true
		case *ch.OrderExpr:
			fills = fills || n.Fill != nil
		}
		return !usesParams
	})
	if usesParams {
		return Result{Unreadable: "This SQL already uses parameters such as {name:String}, so Glint can't add filters to it."}
	}
	f := &clickHouseFinder{Query: q, tables: tables, home: tables.home(), fills: fills}
	f.query(query, clickHouseScope{key: "main", place: "main query"})
	return Result{Targets: inOrder(f.targets)}
}

// clickHouseScope is one SELECT, as scope is for Postgres.
type clickHouseScope struct {
	key, place string
	// ctes are the names of the CTEs this SELECT can see.
	ctes map[string]bool
	// with are the names that WITH gives to expressions, which subqueries see too.
	with map[string]ch.Expr
	// given are the names this SELECT gives to expressions, with those from WITH.
	// ClickHouse reads a name as one of these before it looks for a column. An
	// expression is nil when Glint can't say what it is.
	given map[string]ch.Expr
	// inside are the names being read, which mean the column in what they're given to.
	inside []string
	// from are the tables in this SELECT's FROM that the synced schema has.
	from []clickHouseTable
	// others is whether FROM has anything else, which can have any column.
	others bool
}

type clickHouseTable struct {
	names   []string // what a column's table can be called here
	table   Table
	columns map[string]string
}

func (s clickHouseScope) child(key, place string) clickHouseScope {
	if s.key != "main" {
		place = s.place + " › " + place
	}
	return clickHouseScope{key: s.key + "/" + key, place: place, ctes: s.ctes, with: s.with}
}

type clickHouseFinder struct {
	*clickhousesql.Query
	tables Tables
	home   string
	// fills is whether an ORDER BY has WITH FILL.
	fills bool
	// each, if there is one, gets every SELECT.
	each    func(q *ch.SelectQuery, ons []clickHouseOn, sc clickHouseScope)
	targets []Target
}

func (f *clickHouseFinder) line(at int) int { return strings.Count(f.SQL[:at], "\n") + 1 }

// query reads a query, which can be a SELECT, several joined by UNION, or
// another query in parentheses.
func (f *clickHouseFinder) query(q *ch.SelectQuery, sc clickHouseScope) {
	parts, word := []*ch.SelectQuery{q}, ""
	for part := q; ; {
		next, joined := part.Union, "UNION"
		if part.Except != nil {
			next, joined = part.Except, "EXCEPT"
		} else if part.Intersect != nil {
			next, joined = part.Intersect, "INTERSECT"
		}
		if next == nil {
			break
		}
		word = cmp.Or(word, joined)
		parts, part = append(parts, next), next
	}
	// The other parts see the first one's CTEs.
	sc = f.withs(q, sc)
	for i, part := range parts {
		inner := sc
		if len(parts) > 1 {
			inner = sc.child(fmt.Sprintf("part:%d", i+1), fmt.Sprintf("part %d of the %s", i+1, word))
		}
		if part.InnerQuery != nil {
			f.query(part.InnerQuery, inner)
			continue
		}
		if i > 0 {
			inner = f.withs(part, inner)
		}
		f.selects(part, inner)
	}
}

// withs finds the filters in WITH's queries, and gives the scope after it.
func (f *clickHouseFinder) withs(q *ch.SelectQuery, sc clickHouseScope) clickHouseScope {
	sc, queries := sc.withs(q)
	for _, n := range queries {
		f.query(n.query, sc.child(n.key, n.place))
	}
	return sc
}

type clickHouseCTE struct {
	key, place string
	query      *ch.SelectQuery
}

// withs reads WITH, which names queries and also expressions.
func (sc clickHouseScope) withs(q *ch.SelectQuery) (clickHouseScope, []clickHouseCTE) {
	if q.With == nil {
		return sc, nil
	}
	sc.ctes, sc.with = clone(sc.ctes), clone(sc.with)
	var queries []clickHouseCTE
	for _, cte := range q.With.CTEs {
		if query, ok := cte.Alias.(*ch.SelectQuery); ok {
			if name, ok := cte.Expr.(*ch.Ident); ok {
				sc.ctes[name.Name] = true
				queries = append(queries, clickHouseCTE{"cte:" + name.Name, "CTE " + name.Name, query})
			}
			continue
		}
		name, ok := cte.Alias.(*ch.Ident)
		if !ok {
			continue
		}
		sc.with[name.Name] = cte.Expr
		if query := subquery(cte.Expr); query != nil {
			sc.with[name.Name] = nil
			queries = append(queries, clickHouseCTE{"with:" + name.Name, "subquery " + name.Name, query})
		}
	}
	return sc, queries
}

func clone[V any](m map[string]V) map[string]V {
	out := map[string]V{}
	maps.Copy(out, m)
	return out
}

// subquery is the query that e is, or nil.
func subquery(e ch.Expr) *ch.SelectQuery {
	switch n := clickhousesql.Bare(e).(type) {
	case *ch.SubQuery:
		return n.Select
	case *ch.SelectQuery:
		return n
	}
	return nil
}

// open reads what a SELECT can name: what FROM joins, and what it gives names to
// itself. It also gives the queries in it, apart from FROM's.
func (f *clickHouseFinder) open(q *ch.SelectQuery, sc clickHouseScope) (in clickHouseScope, items []clickHouseItem, ons []clickHouseOn, found []*ch.SelectQuery) {
	if q.From != nil {
		items, ons = fromItems(q.From.Expr)
	}
	sc.given = clone(sc.with)
	for _, item := range items {
		f.source(item, &sc)
	}

	// What's in this SELECT, apart from FROM and other queries.
	parts := []ch.Expr{}
	add := func(e ch.Expr, there bool) {
		if there {
			parts = append(parts, e)
		}
	}
	add(q.DistinctOn, q.DistinctOn != nil)
	for _, item := range q.SelectItems {
		parts = append(parts, item)
	}
	add(q.Prewhere, q.Prewhere != nil)
	add(q.Where, q.Where != nil)
	add(q.GroupBy, q.GroupBy != nil)
	add(q.Having, q.Having != nil)
	add(q.Window, q.Window != nil)
	add(q.Qualify, q.Qualify != nil)
	add(q.OrderBy, q.OrderBy != nil)
	add(q.LimitBy, q.LimitBy != nil)
	for _, on := range ons {
		parts = append(parts, on.clause.Expr)
	}
	give := func(name *ch.Ident, e ch.Expr) {
		if name != nil {
			sc.given[name.Name] = e
		}
	}
	for _, part := range parts {
		clickhousesql.Walk(part, func(e ch.Expr) bool {
			switch n := e.(type) {
			case *ch.SelectQuery:
				found = append(found, n)
				return false
			case *ch.SelectItem:
				give(n.Alias, n.Expr)
			case *ch.ColumnExpr:
				give(n.Alias, n.Expr)
			case *ch.OrderExpr:
				give(n.Alias, n.Expr)
			case *ch.AliasExpr:
				if name, ok := n.Alias.(*ch.Ident); ok {
					give(name, n.Expr)
				}
			}
			return true
		})
	}

	return sc, items, ons, found
}

func (f *clickHouseFinder) selects(q *ch.SelectQuery, sc clickHouseScope) {
	sc, items, ons, found := f.open(q, sc)
	if f.each != nil {
		f.each(q, ons, sc)
	}
	subqueries := 0
	for _, item := range items {
		if item.query == nil {
			continue
		}
		subqueries++
		key := fmt.Sprintf("from:%d", subqueries)
		place := fmt.Sprintf("subquery in FROM on line %d", f.line(int(item.query.Pos())))
		if item.name != "" {
			key, place = "from:"+item.name, "subquery "+item.name
		}
		f.query(item.query, sc.child(key, place))
	}
	for _, on := range ons {
		name := cmp.Or(on.joining.name, fmt.Sprintf("line %d", f.line(on.joining.at)))
		f.clause(sc, "on:"+name, sc.place+", joining "+name, on.clause)
	}
	if q.Prewhere != nil {
		f.clause(sc, "prewhere", sc.place+", in PREWHERE", clickhousesql.Clause{Keyword: "PREWHERE", Expr: q.Prewhere.Expr})
	}
	if q.Where != nil {
		f.clause(sc, "where", sc.place, clickhousesql.Clause{Keyword: "WHERE", Expr: q.Where.Expr})
	}
	if q.Having != nil {
		f.clause(sc, "having", sc.place+", in HAVING", clickhousesql.Clause{Keyword: "HAVING", Expr: q.Having.Expr})
	}

	f.grains(q, ons, sc)

	// Subqueries elsewhere, such as WHERE id IN (SELECT …), numbered in order.
	slices.SortStableFunc(found, func(a, b *ch.SelectQuery) int { return cmp.Compare(a.Pos(), b.Pos()) })
	for i, query := range found {
		f.query(query, sc.child(fmt.Sprintf("sub:%d", i+1), fmt.Sprintf("subquery on line %d", f.line(int(query.Pos())))))
	}
}

// clickHouseItem is one of the things that FROM joins.
type clickHouseItem struct {
	// name is how it's referred to: its alias, or its table's name.
	name  string
	at    int
	table *ch.TableIdentifier
	query *ch.SelectQuery
	// arrays are the names that ARRAY JOIN gives. They hide columns.
	arrays []string
}

// clickHouseOn is a join's condition, and what it joins.
type clickHouseOn struct {
	joining clickHouseItem
	clause  clickhousesql.Clause
}

// fromItems lists what FROM joins. The parser gives them as a chain: the first,
// and the join of all that follow. Each has the condition that joins it.
func fromItems(e ch.Expr) (items []clickHouseItem, ons []clickHouseOn) {
	for {
		join, ok := e.(*ch.JoinExpr)
		if !ok {
			return append(items, fromItem(e)), ons
		}
		item := fromItem(join.Left)
		items = append(items, item)
		if on, ok := join.Constraints.(*ch.OnClause); ok {
			if clause, ok := clickhousesql.On(on); ok {
				ons = append(ons, clickHouseOn{item, clause})
			}
			if on.On != nil && len(on.On.Items) > 1 {
				// The parser put more tables here. What they are doesn't matter.
				items = append(items, clickHouseItem{})
			}
		}
		if join.Right == nil {
			return items, ons
		}
		e = join.Right
	}
}

func fromItem(e ch.Expr) clickHouseItem {
	item := clickHouseItem{}
	if e == nil {
		return item
	}
	item.at = int(e.Pos())
	if join, ok := e.(*ch.JoinTableExpr); ok && join.Table != nil {
		e = join.Table
	}
	if table, ok := e.(*ch.TableExpr); ok {
		e = table.Expr
	}
	if alias, ok := e.(*ch.AliasExpr); ok {
		if name, ok := alias.Alias.(*ch.Ident); ok {
			item.name = name.Name
		}
		e = alias.Expr
	}
	switch n := e.(type) {
	case *ch.TableIdentifier:
		item.table = n
		item.name = cmp.Or(item.name, n.Table.Name)
	case *ch.SubQuery:
		item.query = n.Select
	case *ch.ColumnExprList:
		for _, array := range n.Items {
			column, ok := array.(*ch.ColumnExpr)
			if !ok {
				continue
			}
			if column.Alias != nil {
				item.arrays = append(item.arrays, column.Alias.Name)
			} else if name, ok := column.Expr.(*ch.Ident); ok {
				item.arrays = append(item.arrays, name.Name)
			}
		}
	}
	return item
}

// source adds what a FROM item brings to a SELECT's names.
func (f *clickHouseFinder) source(item clickHouseItem, sc *clickHouseScope) {
	if item.arrays != nil {
		for _, name := range item.arrays {
			sc.given[name] = nil
		}
		return
	}
	if item.table == nil {
		sc.others = true
		return
	}
	table := Table{Schema: f.home, Name: item.table.Table.Name}
	if item.table.Database != nil {
		table.Schema = item.table.Database.Name
	}
	columns, ok := f.tables[table]
	if !ok || item.table.Database == nil && sc.ctes[table.Name] {
		sc.others = true
		return
	}
	names := []string{item.name, table.Name, table.Schema + "." + table.Name}
	sc.from = append(sc.from, clickHouseTable{names: names, table: table, columns: columns})
}

func (f *clickHouseFinder) clause(sc clickHouseScope, name, place string, clause clickhousesql.Clause) {
	var conditions []condition
	for _, part := range f.Conditions(clause) {
		if c, ok := f.condition(sc, part); ok {
			conditions = append(conditions, c)
		}
	}
	f.targets = append(f.targets, targetsOf(sc.key+"/"+name, place, conditions)...)
}

func (f *clickHouseFinder) condition(sc clickHouseScope, part clickhousesql.Condition) (condition, bool) {
	e := clickhousesql.Bare(part.Expr)
	if c, ok := f.boolCondition(sc, part, e); ok {
		return c, true
	}
	left, operator, right, ok := part.Sides()
	if !ok {
		return condition{}, false
	}
	var (
		c      condition
		column ch.Expr
		values []ch.Expr
	)
	switch n := e.(type) {
	case *ch.BinaryOperation:
		column, values = n.LeftExpr, []ch.Expr{n.RightExpr}
		// The operator is read from the SQL, since the parser gets a simpler one for
		// some, such as IS DISTINCT FROM.
		switch operator {
		case "=", "<>", "<", "<=", ">", ">=":
			c.op = operator
		case "==":
			c.op = "="
		case "!=":
			c.op = "<>"
		case "IN", "NOT IN":
			c.op = strings.ToLower(operator)
			if values, ok = listOf(n.RightExpr); !ok {
				return condition{}, false
			}
		default:
			return condition{}, false
		}
	case *ch.BetweenClause:
		if operator != "BETWEEN" {
			return condition{}, false
		}
		c.op = "between"
		column, values = n.Expr, []ch.Expr{n.Between, n.And}
	default:
		return condition{}, false
	}
	written := left
	side, ok := f.column(sc, column)
	if !ok && flipped[c.op] != "" {
		column, values, written = values[0], []ch.Expr{column}, right
		c.op = flipped[c.op]
		side, ok = f.column(sc, column)
	}
	if !ok || side.kind == otherType {
		return condition{}, false
	}
	var operands []operand
	for _, v := range values {
		operands = append(operands, f.operand(v, side))
	}
	if !readValues(&c, side.kind, operands) {
		return condition{}, false
	}
	c.typ, c.sure = side.typ, side.typ != source.Unknown
	switch {
	case c.kind == Text && side.dynamic:
		c.wrap = "toString"
	case c.kind == Boolean && side.typ != source.Bool:
		c.wrap = "toBool"
	}
	f.finish(&c, sc, part, column, written)
	return c, true
}

// listOf are the values in IN (…) or IN […].
func listOf(e ch.Expr) ([]ch.Expr, bool) {
	var list *ch.ColumnExprList
	switch n := e.(type) {
	case *ch.ParamExprList:
		if n.ColumnArgList == nil {
			list = n.Items
		}
	case *ch.ArrayParamList:
		list = n.Items
	}
	if list == nil || len(list.Items) == 0 || list.HasDistinct {
		return nil, false
	}
	return list.Items, true
}

// finish records where a condition is and what its column side is.
func (f *clickHouseFinder) finish(c *condition, sc clickHouseScope, part clickhousesql.Condition, column ch.Expr, written []clickhousesql.Token) {
	c.span = Span{Start: part.Start(), End: part.End()}
	c.written = f.SQL[part.Start():part.End()]
	written = clickhousesql.Unwrapped(written)
	c.column = f.SQL[written[0].Start:written[len(written)-1].End]
	var key []string
	for _, t := range written {
		text := t.Text
		// "status" is the same column as status.
		if t.Kind == clickhousesql.Name {
			if name := t.Value(); plainName(name) {
				text = name
			}
		}
		key = append(key, text)
	}
	c.key = strings.Join(key, " ")
	names := namesIn(column)
	if len(names) > 0 {
		c.name = names[len(names)-1]
	}
	column = clickhousesql.Bare(column)
	if names := namesOf(column); names != nil {
		if e, isGiven := sc.givenTo(names); isGiven {
			if names = namesOf(e); names == nil || names[len(names)-1] != c.name {
				return
			}
		}
		if table, _, ok := sc.resolve(names); ok {
			c.source = &Source{Table: table.table, Column: table.columnOf(names)}
		}
	}
}

func plainName(s string) bool {
	tokens := clickhousesql.Tokens(s)
	return len(tokens) == 1 && tokens[0].Kind == clickhousesql.Word && tokens[0].Text == s
}

// namesOf are the parts of a column's name, such as o and created_at, or nil if
// e isn't just a name.
func namesOf(e ch.Expr) []string {
	switch n := clickhousesql.Bare(e).(type) {
	case *ch.Ident:
		if _, isBool := boolOf(n); isBool || currentWord(n) != "" || n.Name == "*" || n.QuoteType == ch.Unquoted && strings.EqualFold(n.Name, "null") {
			return nil
		}
		return []string{n.Name}
	case *ch.Path:
		var names []string
		for _, field := range n.Fields {
			names = append(names, field.Name)
		}
		return names
	}
	return nil
}

// boolOf reads true and false, which the parser gives as names.
func boolOf(n *ch.Ident) (value, ok bool) {
	if n.QuoteType != ch.Unquoted {
		return false, false
	}
	switch strings.ToLower(n.Name) {
	case "true":
		return true, true
	case "false":
		return false, true
	}
	return false, false
}

// namesIn are those of the column in a column side, such as o.day in
// toStartOfMonth(o.day).
func namesIn(e ch.Expr) []string {
	var names []string
	clickhousesql.Walk(e, func(e ch.Expr) bool {
		if names != nil {
			return false
		}
		if call, ok := e.(*ch.FunctionExpr); ok {
			for _, arg := range valuesOf(call) {
				if names == nil && !isClickHouseConstant(arg) {
					names = namesIn(arg)
				}
			}
			return false
		}
		names = namesOf(e)
		return names == nil
	})
	return names
}

// boolCondition reads true/false tests: is_active IS TRUE, a bare is_active,
// and NOT is_active.
func (f *clickHouseFinder) boolCondition(sc clickHouseScope, part clickhousesql.Condition, e ch.Expr) (condition, bool) {
	var (
		column  ch.Expr
		value   BoolValue
		written = part.Tokens
	)
	switch n := e.(type) {
	case *ch.BinaryOperation:
		left, operator, right, ok := part.Sides()
		if !ok || operator != "IS" && operator != "IS NOT" || len(right) != 1 {
			return condition{}, false
		}
		// IS NOT TRUE is false or empty.
		not := operator == "IS NOT"
		column, written, value = n.LeftExpr, left, BoolValue{Value: right[0].Is("TRUE") != not, OrEmpty: not}
	case *ch.UnaryExpr:
		if !strings.EqualFold(string(n.Kind), "NOT") || namesOf(n.Expr) == nil || len(written) < 2 {
			return condition{}, false
		}
		column, written, value = n.Expr, written[1:], BoolValue{Value: false}
	default:
		if namesOf(e) == nil {
			return condition{}, false
		}
		column, value = e, BoolValue{Value: true}
	}
	side, ok := f.column(sc, column)
	if !ok || side.kind != boolType && side.kind != unknownType && !side.flag {
		return condition{}, false
	}
	c := condition{op: "is", kind: Boolean, boolean: value, typ: source.Bool, sure: true}
	if side.typ != source.Bool {
		// Any number but 0 is true.
		c.wrap = "toBool"
	}
	f.finish(&c, sc, part, column, written)
	return c, true
}

// clickHouseSide is what the column side of a condition holds.
type clickHouseSide struct {
	columnSide
	// flag is whether it's a UInt8, which is often used for true and false.
	flag bool
	// dynamic is whether each row can have a type of its own, as fields inside JSON do.
	dynamic bool
}

// sideOfClickHouse says what a type holds, from its name, such as
// Nullable(DateTime64(3)).
func sideOfClickHouse(typ string) clickHouseSide {
	side := func(kind columnKind, typ source.Type) clickHouseSide {
		return clickHouseSide{columnSide: columnSide{kind, typ}}
	}
	switch name := clickhousesql.ShortType(typ); name {
	case "date", "date32":
		return side(timeType, source.Date)
	case "datetime", "datetime64", "datetime32":
		return side(timeType, source.Moment)
	case "bool", "boolean":
		return side(boolType, source.Bool)
	case "uuid":
		return side(textType, source.UUID)
	case "string", "fixedstring", "enum", "enum8", "enum16":
		return side(textType, source.Text)
	case "float32":
		return side(numberType, source.Float32)
	case "float64", "bfloat16":
		return side(numberType, source.Float64)
	case "uint8":
		out := side(numberType, source.Unknown)
		out.flag = true
		return out
	case "decimal", "decimal32", "decimal64", "decimal128", "decimal256":
		return side(numberType, source.Decimal)
	default:
		if strings.HasPrefix(name, "int") && !strings.HasPrefix(name, "interval") || strings.HasPrefix(name, "uint") {
			return side(numberType, source.Unknown)
		}
	}
	return side(otherType, source.Unknown)
}

// TimeType is what a ClickHouse type holds, if it's a date or a time, and
// otherwise Unknown.
func TimeType(typ string) source.Type {
	if side := sideOfClickHouse(typ); side.kind == timeType {
		return side.typ
	}
	return source.Unknown
}

// What functions give, by their names in lowercase.
var (
	// sameAsItsColumn give what their column holds.
	sameAsItsColumn = words("max min any anylast any_value coalesce ifnull nullif assumenotnull tonullable tolowcardinality materialize identity")
	// clickHouseTimes give a date or time, though which one can depend on the
	// column and the version of ClickHouse.
	clickHouseTimes = words(`date_trunc datetrunc tostartofinterval tostartofday tostartofhour tostartofminute tostartofsecond tostartoffiveminutes
		tostartoffiveminute tostartoftenminutes tostartoffifteenminutes timeslot totimezone
		adddays addweeks addmonths addquarters addyears addhours addminutes addseconds
		subtractdays subtractweeks subtractmonths subtractquarters subtractyears subtracthours subtractminutes subtractseconds
		date_add dateadd date_sub datesub timestamp_add timestampadd timestamp_sub timestampsub`)
	clickHouseReturns = map[string]map[string]bool{
		"Date": words(`todate todate32 date todateornull todateorzero tostartofmonth tostartofquarter tostartofyear tostartofisoyear tomonday
			tostartofweek tolastdayofmonth tolastdayofweek last_day makedate makedate32`),
		"DateTime": words(`todatetime todatetime64 todatetime32 todatetimeornull todatetimeorzero parsedatetimebesteffort parsedatetimebesteffortornull
			parsedatetime64besteffort parsedatetime64besteffortornull parsedatetime fromunixtimestamp from_unixtime fromunixtimestamp64milli`),
		"String": words(`lower upper lowerutf8 upperutf8 lcase ucase trim ltrim rtrim trimleft trimright trimboth substring substr substringutf8 mid left right
			concat replace replaceall replaceone replaceregexpall replaceregexpone regexp_replace regexpextract tostring extract formatdatetime date_format
			datename monthname jsonextractstring json_value jsonextractraw visitparamextractstring simplejsonextractstring domain domainwithoutwww
			topleveldomain path pathfull extracturlparameter dictgetstring transform hex reverse format leftpad`),
		"UInt64": words(`count uniq uniqexact uniqcombined uniqcombined64 uniqhll12 uniqthetasketch length lengthutf8 char_length character_length
			octet_length toyear tomonth toquarter todayofmonth todayofweek todayofyear tohour tominute tosecond toweek toisoweek toisoyear toyearweek
			year month quarter day dayofmonth dayofweek dayofyear hour minute second week yearweek
			toyyyymm toyyyymmdd toyyyymmddhhmmss tounixtimestamp to_unixtimestamp datediff date_diff timestampdiff timestamp_diff age
			toint8 toint16 toint32 toint64 toint128 toint256 touint16 touint32 touint64 touint128 touint256 jsonextractint jsonextractuint
			sum sumwithoverflow round floor ceil ceiling truncate abs row_number`),
		"Float64": words(`avg median quantile quantileexact quantiletdigest quantiletiming stddevpop stddevsamp varpop varsamp tofloat32 tofloat64 jsonextractfloat
			sqrt exp log ln log10 log2`),
		"Bool": words("tobool jsonextractbool"),
	}
)

func words(s string) map[string]bool {
	out := map[string]bool{}
	for _, word := range strings.Fields(s) {
		out[word] = true
	}
	return out
}

func argsOf(call *ch.FunctionExpr) []ch.Expr {
	switch {
	case call.Params == nil:
		return nil
	// In quantile(0.9)(ms), the first ones say how.
	case call.Params.ColumnArgList != nil:
		return call.Params.ColumnArgList.Items
	case call.Params.Items == nil:
		return nil
	}
	return call.Params.Items.Items
}

func nameOf(call *ch.FunctionExpr) string { return strings.ToLower(call.Name.Name) }

// isUnit reports whether e is a unit on its own, such as DAY in
// date_add(DAY, 1, created_at).
func isUnit(e ch.Expr) bool {
	name, ok := clickhousesql.Bare(e).(*ch.Ident)
	if !ok || name.QuoteType != ch.Unquoted {
		return false
	}
	switch strings.ToUpper(name.Name) {
	case "SECOND", "MINUTE", "HOUR", "DAY", "WEEK", "MONTH", "QUARTER", "YEAR":
		return true
	}
	return false
}

// valuesOf are a call's arguments without the unit that some start with. Only
// the first can be one: the last in date_add(DAY, 1, day) is a column.
func valuesOf(call *ch.FunctionExpr) []ch.Expr {
	args := argsOf(call)
	switch nameOf(call) {
	case "date_add", "dateadd", "date_sub", "datesub", "timestamp_add", "timestampadd", "timestamp_sub", "timestampsub",
		"date_diff", "datediff", "timestamp_diff", "timestampdiff":
		if len(args) > 0 && isUnit(args[0]) {
			return args[1:]
		}
	}
	return args
}

func isClickHouseConstant(e ch.Expr) bool {
	switch n := clickhousesql.Bare(e).(type) {
	case *ch.StringLiteral, *ch.NumberLiteral, *ch.BoolLiteral, *ch.NullLiteral:
		return true
	case *ch.Ident:
		_, isBool := boolOf(n)
		return isBool || n.QuoteType == ch.Unquoted && strings.EqualFold(n.Name, "null")
	case *ch.IntervalExpr:
		return isClickHouseConstant(n.Expr)
	case *ch.UnaryExpr:
		return isClickHouseConstant(n.Expr)
	case *ch.FunctionExpr:
		args := argsOf(n)
		return strings.HasPrefix(nameOf(n), "tointerval") && len(args) == 1 && isClickHouseConstant(args[0])
	}
	return false
}

// givenTo is what this SELECT or WITH gives a name to. It isn't given when it's
// only another name for the column of that name, as in o.day AS day.
func (s clickHouseScope) givenTo(names []string) (ch.Expr, bool) {
	if len(names) != 1 || slices.Contains(s.inside, names[0]) {
		return nil, false
	}
	e, ok := s.given[names[0]]
	return e, ok
}

// maxNames is how many names in a row Glint follows, each given to the next.
const maxNames = 20

// column reads the column side of a condition: a column, a cast of one, or a
// function of one and constants, such as toStartOfMonth(created_at).
func (f *clickHouseFinder) column(sc clickHouseScope, e ch.Expr) (clickHouseSide, bool) {
	unknown := clickHouseSide{}
	e = clickhousesql.Bare(e)
	if names := namesOf(e); names != nil {
		if e, isGiven := sc.givenTo(names); isGiven {
			if e == nil || len(sc.inside) == maxNames {
				return unknown, true
			}
			sc.inside = append(slices.Clone(sc.inside), names[0])
			if same := namesOf(e); same != nil && same[len(same)-1] == names[0] {
				return f.named(sc, same), true
			}
			if isClickHouseConstant(e) {
				return unknown, false
			}
			side, ok := f.column(sc, e)
			if !ok {
				return unknown, true
			}
			// A setting can make ClickHouse look for the column first, so it's asked.
			if side.kind == timeType {
				side.typ = source.Unknown
			}
			return side, true
		}
		return f.named(sc, names), true
	}
	switch n := e.(type) {
	case *ch.CastExpr:
		if _, ok := f.column(sc, n.Expr); !ok {
			return unknown, false
		}
		return sideOfClickHouse(f.typeText(n.AsType)), true
	case *ch.BinaryOperation:
		if n.Operation != ch.TokenKindDash {
			return unknown, false
		}
		if _, ok := f.column(sc, n.LeftExpr); !ok {
			return unknown, false
		}
		return sideOfClickHouse(f.typeText(n.RightExpr)), true
	// A part of a tuple, or of JSON.
	case *ch.IndexOperation:
		side, ok := f.column(sc, n.Object)
		if n.Operation != ch.TokenKindDot {
			return sideOfClickHouse(f.typeText(n.Index)), ok
		}
		return clickHouseSide{dynamic: side.dynamic}, ok
	// One in an array or a map.
	case *ch.ObjectParams:
		side, ok := f.column(sc, n.Object)
		if n.Params == nil || n.Params.Items == nil || len(n.Params.Items.Items) != 1 || !isClickHouseConstant(n.Params.Items.Items[0]) {
			return unknown, false
		}
		return clickHouseSide{dynamic: side.dynamic}, ok
	case *ch.ExtractExpr:
		// EXTRACT(YEAR FROM created_at)
		if len(n.Parameters) != 1 {
			return unknown, false
		}
		from, ok := n.Parameters[0].(*ch.IntervalFrom)
		if !ok {
			return unknown, false
		}
		_, ok = f.column(sc, from.FromExpr)
		return sideOfClickHouse("UInt64"), ok
	case *ch.FunctionExpr:
		var column ch.Expr
		for _, arg := range valuesOf(n) {
			if isClickHouseConstant(arg) {
				continue
			}
			if column != nil {
				return unknown, false
			}
			column = arg
		}
		if column == nil {
			return unknown, false
		}
		side, ok := f.column(sc, column)
		if !ok {
			return unknown, false
		}
		name := nameOf(n)
		switch {
		case sameAsItsColumn[name]:
			return side, true
		case clickHouseTimes[name]:
			return clickHouseSide{columnSide: columnSide{kind: timeType}}, true
		}
		for typ, functions := range clickHouseReturns {
			if functions[name] {
				return sideOfClickHouse(typ), true
			}
		}
		// Their type depends on the column's.
		if strings.HasPrefix(name, "todecimal") {
			return sideOfClickHouse("Decimal"), true
		}
		return unknown, true
	}
	return unknown, false
}

// typeText is a type in a cast, as text.
func (f *clickHouseFinder) typeText(e ch.Expr) string {
	if text, ok := e.(*ch.StringLiteral); ok {
		return text.Literal
	}
	if e == nil {
		return ""
	}
	return ch.Format(e)
}

// named says what a column holds, by its name.
func (f *clickHouseFinder) named(sc clickHouseScope, names []string) clickHouseSide {
	if _, typ, ok := sc.resolve(names); ok {
		side := sideOfClickHouse(typ)
		side.dynamic = clickhousesql.ShortType(typ) == "dynamic"
		// Something else in FROM can have a column of the same name, so it's asked.
		if len(names) == 1 && sc.others && side.kind == timeType {
			side.typ = source.Unknown
		}
		if side.dynamic {
			side.kind = unknownType
		}
		return side
	}
	// It can be a field inside one, such as props.country in JSON.
	for n := len(names) - 1; n > 0; n-- {
		if _, typ, ok := sc.resolve(names[:n]); ok {
			short := clickhousesql.ShortType(typ)
			return clickHouseSide{dynamic: short == "json" || short == "dynamic" || short == "object"}
		}
	}
	return clickHouseSide{}
}

// columnOf is a column's name in t, without the table's.
func (t clickHouseTable) columnOf(names []string) string {
	whole := strings.Join(names, ".")
	for _, name := range t.names {
		if rest, ok := strings.CutPrefix(whole, name+"."); ok {
			if _, ok := t.columns[rest]; ok {
				return rest
			}
		}
	}
	return whole
}

// resolve finds the one synced table column that names are, and its type.
func (s clickHouseScope) resolve(names []string) (clickHouseTable, string, bool) {
	var (
		table clickHouseTable
		typ   string
		found int
	)
	for _, t := range s.from {
		if of, ok := t.columns[t.columnOf(names)]; ok {
			table, typ = t, of
			found++
		}
	}
	return table, typ, found == 1
}

// operand reads the value side of a condition.
func (f *clickHouseFinder) operand(e ch.Expr, column clickHouseSide) operand {
	v, typ := f.time(e)
	// In a Date column, "at least 30 days before today" is the last 30 days. In
	// others it isn't quite, since those have a time of day.
	if v.kind == relative && v.rel.trunc == Day && v.rel.offset && typ == source.Date && (column.typ == source.Date || column.typ == source.Unknown) {
		v.rel.trunc = ""
	}
	lit := f.literal(e)
	// ClickHouse compares true and false with 1 and 0 too.
	if lit != nil && lit.kind == Number && column.kind == boolType {
		switch lit.text {
		case "1":
			lit = &literal{Boolean, "true"}
		case "0":
			lit = &literal{Boolean, "false"}
		}
	}
	return operand{time: v, literal: lit}
}

// literal reads a constant that isn't a time, or gives nil.
func (f *clickHouseFinder) literal(e ch.Expr) *literal {
	switch n := clickhousesql.Bare(e).(type) {
	case *ch.StringLiteral:
		return &literal{Text, f.text(n)}
	case *ch.NumberLiteral:
		return numberLiteral(strings.TrimPrefix(n.Literal, "+"))
	case *ch.UnaryExpr:
		if n.Kind != ch.TokenKindMinus && n.Kind != ch.TokenKindPlus {
			return nil
		}
		if inner := f.literal(n.Expr); inner != nil && inner.kind == Number && !strings.HasPrefix(inner.text, "-") {
			return &literal{Number, strings.TrimPrefix(string(n.Kind), "+") + inner.text}
		}
	case *ch.Ident:
		if value, ok := boolOf(n); ok {
			return &literal{Boolean, strconv.FormatBool(value)}
		}
	}
	return nil
}

// text is what a text in quotes says. The parser leaves its escapes as they are.
func (f *clickHouseFinder) text(n *ch.StringLiteral) string {
	i, found := slices.BinarySearchFunc(f.Tokens, int(n.LiteralPos), func(t clickhousesql.Token, at int) int {
		switch {
		case t.End <= at:
			return -1
		case t.Start > at:
			return 1
		}
		return 0
	})
	if !found || f.Tokens[i].Kind != clickhousesql.String {
		return n.Literal
	}
	return f.Tokens[i].Value()
}

// time reads a time: a date in the SQL, or the current time, perhaps truncated
// or moved. It also gives its type, if that's clear.
func (f *clickHouseFinder) time(e ch.Expr) (value, source.Type) {
	e = clickhousesql.Bare(e)
	if text, ok := e.(*ch.StringLiteral); ok {
		if t, ok := parseTime(f.text(text)); ok {
			return value{kind: absolute, bound: t}, source.Unknown
		}
		return value{kind: plainString}, source.Unknown
	}
	if rel, typ, ok := f.relative(e); ok {
		return value{kind: relative, rel: rel}, typ
	}
	if v, typ, ok := f.typedTime(e); ok {
		return v, typ
	}
	if anchored(e) && isFixed(e) {
		return value{kind: timeExpr}, source.Unknown
	}
	return value{}, source.Unknown
}

// typedTime reads toDate('2026-01-31'), and the same as a cast.
func (f *clickHouseFinder) typedTime(e ch.Expr) (value, source.Type, bool) {
	var (
		inner ch.Expr
		typ   source.Type
	)
	switch n := e.(type) {
	case *ch.CastExpr:
		inner, typ = n.Expr, TimeType(f.typeText(n.AsType))
	case *ch.BinaryOperation:
		if n.Operation == ch.TokenKindDash {
			inner, typ = n.LeftExpr, TimeType(f.typeText(n.RightExpr))
		}
	case *ch.FunctionExpr:
		args := argsOf(n)
		name := nameOf(n)
		if day, ok := dayOf(args); ok && (name == "makedate" || name == "makedate32") {
			return value{kind: absolute, bound: day}, source.Date, true
		}
		if len(args) == 0 {
			return value{}, source.Unknown, false
		}
		inner, typ = args[0], conversion(name)
		// A second one is a time zone, or how many digits a second has.
		if len(args) > 1 {
			if _, isDigits := clickhousesql.Bare(args[1]).(*ch.NumberLiteral); !isDigits || len(args) > 2 {
				if _, isText := clickhousesql.Bare(inner).(*ch.StringLiteral); isText && typ != source.Unknown {
					return value{kind: timeExpr}, typ, true
				}
				return value{}, source.Unknown, false
			}
		}
	}
	if inner == nil || typ == source.Unknown {
		return value{}, source.Unknown, false
	}
	text, ok := clickhousesql.Bare(inner).(*ch.StringLiteral)
	if !ok {
		return value{}, source.Unknown, false
	}
	t, ok := parseTime(f.text(text))
	if !ok {
		return value{kind: timeExpr}, typ, true
	}
	if typ == source.Date {
		t, _, _ = strings.Cut(t, "T")
	}
	return value{kind: absolute, bound: t}, typ, true
}

// conversion is the type that a function turns a time into.
func conversion(name string) source.Type {
	switch name {
	case "todate", "todate32", "date":
		return source.Date
	case "todatetime", "todatetime64", "todatetime32", "timestamp", "parsedatetimebesteffort", "parsedatetime64besteffort":
		return source.Moment
	}
	return source.Unknown
}

// dayOf reads the numbers in makeDate(2026, 1, 31).
func dayOf(args []ch.Expr) (string, bool) {
	if len(args) != 3 {
		return "", false
	}
	var parts [3]int
	for i, arg := range args {
		n, ok := countOf(arg)
		if !ok {
			return "", false
		}
		parts[i] = n
	}
	return parseTime(fmt.Sprintf("%04d-%02d-%02d", parts[0], parts[1], parts[2]))
}

func countOf(e ch.Expr) (int, bool) {
	n, ok := clickhousesql.Bare(e).(*ch.NumberLiteral)
	if !ok {
		return 0, false
	}
	count, err := strconv.Atoi(n.Literal)
	return count, err == nil
}

// currentTimes are the functions that give the current time, and their types.
var currentTimes = map[string]source.Type{
	"now": source.Moment, "now64": source.Moment, "current_timestamp": source.Moment, "today": source.Date, "current_date": source.Date,
	"curdate": source.Date, "yesterday": source.Date,
}

// currentWord is the function that newer versions run for CURRENT_DATE and
// CURRENT_TIMESTAMP without parentheses, or "".
func currentWord(e ch.Expr) string {
	if n, ok := clickhousesql.Bare(e).(*ch.Ident); ok && n.QuoteType == ch.Unquoted {
		switch name := strings.ToLower(n.Name); name {
		case "current_date", "current_timestamp":
			return name
		}
	}
	return ""
}

// anchored reports whether e has the current time or a typed one.
func anchored(e ch.Expr) bool {
	found := false
	clickhousesql.Walk(e, func(e ch.Expr) bool {
		if currentWord(e) != "" {
			found = true
		}
		if call, ok := e.(*ch.FunctionExpr); ok {
			name, args := nameOf(call), argsOf(call)
			found = found || currentTimes[name] != "" || conversion(name) != source.Unknown && len(args) > 0 && isClickHouseConstant(args[0])
		}
		return !found
	})
	return found
}

// isFixed reports whether e is the same for every row, as it is without columns
// and subqueries. Kinds of SQL it doesn't know count as different.
func isFixed(e ch.Expr) bool {
	if isClickHouseConstant(e) || currentWord(e) != "" {
		return true
	}
	switch n := clickhousesql.Bare(e).(type) {
	case *ch.BinaryOperation:
		if n.Operation == ch.TokenKindDash {
			return isFixed(n.LeftExpr)
		}
		return n.Operation != ch.TokenKindArrow && isFixed(n.LeftExpr) && isFixed(n.RightExpr)
	case *ch.UnaryExpr:
		return isFixed(n.Expr)
	case *ch.CastExpr:
		return isFixed(n.Expr)
	case *ch.IntervalExpr:
		return isFixed(n.Expr)
	case *ch.FunctionExpr:
		for _, arg := range valuesOf(n) {
			if !isFixed(arg) {
				return false
			}
		}
		return true
	}
	return false
}

// relative reads the forms of the current time that can be put into words.
func (f *clickHouseFinder) relative(e ch.Expr) (relTime, source.Type, bool) {
	no := func() (relTime, source.Type, bool) { return relTime{}, source.Unknown, false }
	if name := currentWord(e); name != "" {
		return f.relativeCall(name, nil)
	}
	switch n := clickhousesql.Bare(e).(type) {
	case *ch.CastExpr:
		return f.converted(n.Expr, TimeType(f.typeText(n.AsType)))
	case *ch.BinaryOperation:
		if n.Operation == ch.TokenKindDash {
			return f.converted(n.LeftExpr, TimeType(f.typeText(n.RightExpr)))
		}
		// today() - 7, or now() - INTERVAL 7 DAY
		sign := map[ch.TokenKind]int{ch.TokenKindPlus: 1, ch.TokenKindMinus: -1}[n.Operation]
		if sign == 0 {
			return no()
		}
		base, typ, ok := f.relative(n.LeftExpr)
		if !ok || base.offset {
			return no()
		}
		// Without a unit it's days for a date, and seconds for a time.
		if days, ok := countOf(n.RightExpr); ok {
			if typ != source.Date {
				return no()
			}
			base.count, base.unit, base.offset = sign*days, Day, true
			return base, typ, true
		}
		return moveBy(base, typ, sign, n.RightExpr)
	case *ch.FunctionExpr:
		return f.relativeCall(nameOf(n), argsOf(n))
	}
	return no()
}

func (f *clickHouseFinder) relativeCall(name string, args []ch.Expr) (relTime, source.Type, bool) {
	no := func() (relTime, source.Type, bool) { return relTime{}, source.Unknown, false }
	if typ, ok := currentTimes[name]; ok {
		// Perhaps in a time zone.
		for _, arg := range args {
			if !isClickHouseConstant(arg) {
				return no()
			}
		}
		switch {
		case name == "yesterday":
			return relTime{trunc: Day, count: -1, unit: Day, offset: true}, typ, true
		case typ == source.Date:
			return relTime{trunc: Day}, typ, true
		}
		return relTime{}, typ, true
	}
	if len(args) == 0 {
		return no()
	}
	if to := conversion(name); to != source.Unknown {
		for _, arg := range args[1:] {
			if !isClickHouseConstant(arg) {
				return no()
			}
		}
		return f.converted(args[0], to)
	}
	// subtractDays(now(), 30)
	for prefix, sign := range map[string]int{"subtract": -1, "add": 1} {
		unit, ok := strings.CutPrefix(name, prefix)
		if !ok || len(args) != 2 {
			continue
		}
		base, typ, isRelative := f.relative(args[0])
		count, isCount := countOf(args[1])
		by := unitNamed(strings.TrimSuffix(unit, "s"))
		if !isRelative || base.offset || !isCount || by == "" {
			return no()
		}
		base.count, base.unit, base.offset = sign*count, by, true
		return base, typ, true
	}
	switch name {
	case "date_sub", "datesub", "timestamp_sub", "timestampsub", "date_add", "dateadd", "timestamp_add", "timestampadd":
		sign := 1
		if strings.HasSuffix(name, "sub") {
			sign = -1
		}
		switch len(args) {
		// date_sub(now(), INTERVAL 30 DAY)
		case 2:
			base, typ, ok := f.relative(args[0])
			if !ok || base.offset {
				return no()
			}
			return moveBy(base, typ, sign, args[1])
		// date_sub(DAY, 30, now())
		case 3:
			unit, isName := clickhousesql.Bare(args[0]).(*ch.Ident)
			count, isCount := countOf(args[1])
			base, typ, ok := f.relative(args[2])
			if !ok || base.offset || !isName || !isCount || unitNamed(unit.Name) == "" {
				return no()
			}
			base.count, base.unit, base.offset = sign*count, unitNamed(unit.Name), true
			return base, typ, true
		}
		return no()
	}
	unit, column, ok := f.truncation(name, args)
	if !ok {
		return no()
	}
	inner, typ, ok := f.relative(column)
	if !ok {
		return no()
	}
	switch {
	case unit == "" || inner.trunc != "" && inner.trunc != Day:
		return relTime{odd: true}, source.Unknown, true
	// The start of last month is the same as the start of this one, a month back.
	case inner.offset && inner.unit != unit:
		return no()
	}
	inner.trunc = unit
	switch {
	case unit == Day && typ == source.Moment, name == "date_trunc", name == "datetrunc":
		typ = source.Unknown
	default:
		typ = source.Date
	}
	return inner, typ, true
}

// truncation reads a call that gives the start of a unit, such as
// toStartOfMonth(created_at). The unit is "" for one Glint has no word for.
func (f *clickHouseFinder) truncation(name string, args []ch.Expr) (unit Unit, column ch.Expr, ok bool) {
	constants := func(rest []ch.Expr) bool {
		return !slices.ContainsFunc(rest, func(e ch.Expr) bool { return !isClickHouseConstant(e) })
	}
	switch name {
	case "date_trunc", "datetrunc":
		if len(args) < 2 || !constants(args[2:]) {
			return "", nil, false
		}
		text, isText := clickhousesql.Bare(args[0]).(*ch.StringLiteral)
		if !isText {
			return "", nil, false
		}
		return unitNamed(f.text(text)), args[1], true
	}
	if len(args) == 0 || !constants(args[1:]) {
		return "", nil, false
	}
	switch name {
	case "tostartofday":
		return Day, args[0], true
	case "tomonday":
		return Week, args[0], true
	case "tostartofmonth":
		return Month, args[0], true
	case "tostartofquarter":
		return Quarter, args[0], true
	case "tostartofyear":
		return Year, args[0], true
	case "tostartofweek":
		// Without a mode, it starts on Sunday. Glint's weeks start on Monday.
		if len(args) > 1 {
			if mode, ok := countOf(args[1]); ok && mode == 1 {
				return Week, args[0], true
			}
		}
		return "", args[0], true
	}
	if strings.HasPrefix(name, "tostartof") {
		return "", args[0], true
	}
	return "", nil, false
}

// unitNamed is the unit with a name, or "" for one that periods don't have.
func unitNamed(name string) Unit {
	switch u := Unit(strings.ToLower(name)); u {
	case Day, Week, Month, Quarter, Year:
		return u
	}
	return ""
}

// moveBy adds an interval, such as INTERVAL 30 DAY or toIntervalDay(30), to a time.
func moveBy(base relTime, typ source.Type, sign int, interval ch.Expr) (relTime, source.Type, bool) {
	var (
		count int
		unit  Unit
		ok    bool
	)
	switch n := clickhousesql.Bare(interval).(type) {
	case *ch.IntervalExpr:
		if n.Unit != nil {
			unit = unitNamed(strings.TrimSuffix(strings.ToLower(n.Unit.Name), "s"))
		}
		count, ok = countOf(n.Expr)
	case *ch.FunctionExpr:
		if name, isInterval := strings.CutPrefix(nameOf(n), "tointerval"); isInterval && len(argsOf(n)) == 1 {
			unit = unitNamed(name)
			count, ok = countOf(argsOf(n)[0])
		}
	}
	if !ok || unit == "" {
		return relTime{}, source.Unknown, false
	}
	base.count, base.unit, base.offset = sign*count, unit, true
	return base, typ, true
}

// converted reads the current time turned into another type. Turning it into a
// date starts its day. A date turned into a time is its midnight.
func (f *clickHouseFinder) converted(e ch.Expr, to source.Type) (relTime, source.Type, bool) {
	rel, _, ok := f.relative(e)
	if !ok || to == source.Unknown {
		return relTime{}, source.Unknown, false
	}
	if to == source.Date && rel.trunc == "" && !rel.odd {
		if rel.offset {
			return relTime{}, source.Unknown, false
		}
		rel.trunc = Day
	}
	return rel, to, true
}
