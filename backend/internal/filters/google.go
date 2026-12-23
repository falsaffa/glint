package filters

import (
	"cmp"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/falsaffa/glint/backend/internal/googlesql"
	"github.com/falsaffa/glint/backend/internal/source"
)

// This file finds filters in GoogleSQL, BigQuery's SQL, by the same rules as
// walk.go and conditions.go do in Postgres's.

type node = googlesql.Node

func findGoogle(sql string, tables Tables) Result {
	root, err := googlesql.Tree(sql)
	switch {
	case err != nil && emptySQL(sql):
		return Result{}
	case err != nil && strings.Contains(err.Error(), "Expected end of input") && strings.Contains(sql, ";"):
		return Result{Unreadable: "Filters only work with a single statement."}
	case err != nil:
		return Result{Unreadable: "Glint couldn't read this SQL: " + strings.TrimSuffix(err.Error(), ".") + "."}
	case root.Kind != "QueryStatement":
		return Result{Unreadable: "Only SELECT queries can have filters."}
	}
	usesParams, usesPipes := false, false
	root.Walk(func(n *node) bool {
		usesParams = usesParams || n.Kind == "ParameterExpr"
		usesPipes = usesPipes || n.Kind == "FromQuery" || strings.HasPrefix(n.Kind, "Pipe")
		return true
	})
	if usesParams {
		return Result{Unreadable: "This SQL already uses parameters such as @name or ?, so Glint can't add filters to it."}
	}
	if usesPipes {
		return Result{Unreadable: "Filters aren't available for SQL that uses pipes (|>)."}
	}
	f := &googleFinder{sql: sql, tables: tables}
	f.query(root.Child("Query"), googleScope{key: "main", place: "main query"})
	slices.SortFunc(f.targets, func(a, b Target) int { return cmp.Compare(a.Conditions[0].Start, b.Conditions[0].Start) })
	return Result{Targets: f.targets}
}

var googleComments = regexp.MustCompile(`(?s)/\*.*?\*/|(--|#)[^\n]*`)

// emptySQL reports whether sql has only spaces, comments, and semicolons.
func emptySQL(sql string) bool {
	return strings.Trim(googleComments.ReplaceAllString(sql, ""), " \t\r\n;") == ""
}

// googleScope is one SELECT, as scope is for Postgres.
type googleScope struct {
	key, place string
	// ctes are the names of the CTEs this SELECT can see, in lowercase.
	ctes map[string]bool
	// from are the tables in this SELECT's FROM.
	from []googleTable
}

// googleTable is a table in FROM that the synced schema has.
type googleTable struct {
	alias string
	table Table
	// columns are by name in lowercase, since GoogleSQL ignores their case.
	columns map[string]googleColumn
}

type googleColumn struct{ name, typ string }

func (s googleScope) child(key, place string) googleScope {
	if s.key != "main" {
		place = s.place + " › " + place
	}
	return googleScope{key: s.key + "/" + key, place: place, ctes: s.ctes}
}

type googleFinder struct {
	sql     string
	tables  Tables
	targets []Target
}

func (f *googleFinder) line(at int) int { return strings.Count(f.sql[:at], "\n") + 1 }

// query reads a query, which can be a SELECT, several joined by UNION, or
// another query in parentheses.
func (f *googleFinder) query(q *node, sc googleScope) {
	if with := q.Child("WithClause"); with != nil {
		names := map[string]bool{}
		for name := range sc.ctes {
			names[name] = true
		}
		var ctes []*node
		for _, entry := range with.Children {
			if cte := entry.Child("AliasedQuery"); cte != nil {
				ctes = append(ctes, cte)
				names[strings.ToLower(cte.Child("Identifier").Text)] = true
			}
		}
		sc.ctes = names
		for _, cte := range ctes {
			name := cte.Child("Identifier").Text
			f.query(cte.Child("Query"), sc.child("cte:"+strings.ToLower(name), "CTE "+name))
		}
	}
	for _, c := range q.Children {
		switch c.Kind {
		case "Select":
			f.selects(c, q.Child("OrderBy"), sc)
		case "SetOperation":
			f.setOperation(c, sc)
		case "Query":
			f.query(c, sc)
		}
	}
}

func (f *googleFinder) setOperation(op *node, sc googleScope) {
	word, part := "UNION", 0
	for _, c := range op.Children {
		switch c.Kind {
		case "SetOperationMetadataList":
			// Without parentheses, only the same operation can be repeated.
			if first := c.Child("SetOperationMetadata"); first != nil {
				if t := first.Child("SetOperationType"); t != nil {
					word = strings.ToUpper(f.sql[t.Start:t.End])
				}
			}
		case "Select", "Query":
			part++
			inner := sc.child(fmt.Sprintf("part:%d", part), fmt.Sprintf("part %d of the %s", part, word))
			if c.Kind == "Select" {
				f.selects(c, nil, inner)
			} else {
				f.query(c, inner)
			}
		}
	}
}

func (f *googleFinder) selects(sel, orderBy *node, sc googleScope) {
	from := sel.Child("FromClause")
	var ons []*node
	if from != nil {
		for _, item := range from.Children {
			f.sources(item, &sc)
		}
		subqueries := 0
		for _, item := range from.Children {
			ons = append(ons, f.from(item, sc, &subqueries)...)
		}
	}
	if where := sel.Child("WhereClause"); where != nil {
		f.clause(sc, "where", sc.place, where)
	}
	if having := sel.Child("Having"); having != nil {
		f.clause(sc, "having", sc.place+", in HAVING", having)
	}

	// Subqueries elsewhere, such as WHERE id IN (SELECT …), numbered in order.
	var found []*node
	parts := ons
	for _, c := range sel.Children {
		if c != from {
			parts = append(parts, c)
		}
	}
	if orderBy != nil {
		parts = append(parts, orderBy)
	}
	for _, part := range parts {
		part.Walk(func(n *node) bool {
			if n.Kind == "Query" {
				found = append(found, n)
				return false
			}
			return true
		})
	}
	slices.SortFunc(found, func(a, b *node) int { return cmp.Compare(a.Start, b.Start) })
	for i, q := range found {
		f.query(q, sc.child(fmt.Sprintf("sub:%d", i+1), fmt.Sprintf("subquery on line %d", f.line(q.Start))))
	}
}

// from looks for conditions in a FROM item's joins and subqueries. It returns
// the joins' ON clauses.
func (f *googleFinder) from(item *node, sc googleScope, subqueries *int) []*node {
	switch item.Kind {
	case "ParenthesizedJoin":
		if join := item.Child("Join"); join != nil {
			return f.from(join, sc, subqueries)
		}
	case "Join":
		var (
			ons   []*node
			right *node
		)
		for _, c := range item.Children {
			if c.Kind == "OnClause" {
				ons = append(ons, c)
			} else if isTableExpression(c) {
				ons = append(ons, f.from(c, sc, subqueries)...)
				right = c
			}
		}
		if on := item.Child("OnClause"); on != nil && right != nil {
			name := googleItemName(right)
			if name == "" {
				name = fmt.Sprintf("line %d", f.line(right.Start))
			}
			f.clause(sc, "on:"+strings.ToLower(name), sc.place+", joining "+name, on)
		}
		return ons
	case "TableSubquery":
		*subqueries++
		key := fmt.Sprintf("from:%d", *subqueries)
		place := fmt.Sprintf("subquery in FROM on line %d", f.line(item.Child("Query").Start))
		if alias := googleItemName(item); alias != "" {
			key, place = "from:"+strings.ToLower(alias), "subquery "+alias
		}
		f.query(item.Child("Query"), sc.child(key, place))
	}
	return nil
}

func isTableExpression(n *node) bool {
	switch n.Kind {
	case "TablePathExpression", "TableSubquery", "Join", "ParenthesizedJoin", "TVF":
		return true
	}
	return false
}

// googleItemName is how a FROM item is referred to: its alias, or its table's name.
func googleItemName(item *node) string {
	if alias := item.Child("Alias"); alias != nil {
		return alias.Child("Identifier").Text
	}
	if path := item.Child("PathExpression"); path != nil {
		names := tablePath(path)
		return names[len(names)-1]
	}
	return ""
}

// tablePath splits a table's name into its parts. Backticks can go around each
// part or around several, as in `my-project.shop.orders`.
func tablePath(path *node) []string {
	return strings.Split(strings.Join(pathNames(path), "."), ".")
}

func pathNames(path *node) []string {
	var names []string
	for _, c := range path.Children {
		names = append(names, c.Text)
	}
	return names
}

// sources adds the synced tables named in a FROM item, through its joins.
func (f *googleFinder) sources(item *node, sc *googleScope) {
	switch item.Kind {
	case "Join", "ParenthesizedJoin":
		for _, c := range item.Children {
			f.sources(c, sc)
		}
	case "TablePathExpression":
		path := item.Child("PathExpression")
		if path == nil {
			return // UNNEST
		}
		names := tablePath(path)
		if len(names) < 2 || (len(path.Children) == 1 && sc.ctes[strings.ToLower(path.Children[0].Text)]) {
			return
		}
		last := len(names) - 1
		table, columns, ok := f.lookup(Table{Schema: strings.Join(names[:last], "."), Name: names[last]})
		if !ok {
			return
		}
		t := googleTable{alias: strings.ToLower(googleItemName(item)), table: table, columns: map[string]googleColumn{}}
		for name, typ := range columns {
			t.columns[strings.ToLower(name)] = googleColumn{name, typ}
		}
		sc.from = append(sc.from, t)
	}
}

// lookup finds a table in the synced schema. A daily table, such as
// events_20261201, or some of them, such as events_202612*, are in it as events_*.
func (f *googleFinder) lookup(t Table) (Table, map[string]string, bool) {
	if columns, ok := f.tables[t]; ok {
		return t, columns, true
	}
	if i := strings.LastIndex(t.Name, "_"); i >= 0 && strings.Trim(t.Name[i+1:], "0123456789*") == "" {
		t.Name = t.Name[:i+1] + "*"
		columns, ok := f.tables[t]
		return t, columns, ok
	}
	return Table{}, nil, false
}

func (f *googleFinder) clause(sc googleScope, name, place string, clause *node) {
	var (
		conditions []condition
		read       func(*node)
	)
	read = func(n *node) {
		if n.Kind == "AndExpr" {
			for _, c := range n.Children {
				read(c)
			}
			return
		}
		if c, ok := f.condition(sc, n); ok {
			conditions = append(conditions, c)
		}
	}
	for _, c := range clause.Children {
		read(c)
	}
	f.targets = append(f.targets, targetsOf(sc.key+"/"+name, place, conditions)...)
}

func (f *googleFinder) condition(sc googleScope, n *node) (condition, bool) {
	if c, ok := f.boolCondition(sc, n); ok {
		return c, true
	}
	var (
		c      condition
		column *node
		values []*node
	)
	switch {
	case n.Kind == "BinaryExpression" && len(n.Children) == 2 && !n.Not:
		c.op = n.Op
		if c.op == "!=" {
			c.op = "<>"
		}
		if _, ok := flipped[c.op]; !ok {
			return condition{}, false
		}
		column, values = n.Children[0], n.Children[1:]
	case n.Kind == "BetweenExpression" && len(n.Children) == 3 && !n.Not:
		c.op = "between"
		column, values = n.Children[0], n.Children[1:]
	case n.Kind == "InExpression" && len(n.Children) == 2 && n.Children[1].Kind == "InList":
		c.op = map[bool]string{false: "in", true: "not in"}[n.Not]
		column, values = n.Children[0], n.Children[1].Children
	default:
		return condition{}, false
	}
	side, ok := f.column(sc, column)
	if !ok && flipped[c.op] != "" {
		column, values = n.Children[1], n.Children[:1]
		c.op = flipped[c.op]
		side, ok = f.column(sc, column)
	}
	if !ok || side.kind == otherType {
		return condition{}, false
	}
	var (
		operands []operand
		types    []source.Type
	)
	for _, v := range values {
		o, typ := googleOperand(v, side.typ)
		operands, types = append(operands, o), append(types, typ)
	}
	if !readValues(&c, side.kind, operands) {
		return condition{}, false
	}
	c.typ, c.sure = side.typ, side.typ != source.Unknown
	if c.kind == Date && c.typ == source.Unknown {
		c.typ = comparedWith(types)
	}
	f.finish(&c, sc, n, column)
	return c, true
}

// comparedWith is the type of a column of unknown type, from the values it's
// compared with. BigQuery compares a timestamp only with a timestamp. It also
// compares a datetime with a date, so a date says less: see typeFor.
func comparedWith(types []source.Type) source.Type {
	out := source.Unknown
	for _, t := range types {
		switch {
		case t == source.Moment || t == source.Clock:
			return t
		case t == source.Date:
			out = t
		}
	}
	return out
}

// finish records where a condition is and what its column side is.
func (f *googleFinder) finish(c *condition, sc googleScope, n, column *node) {
	c.span = Span{Start: n.Start, End: n.End}
	c.written = f.sql[n.Start:n.End]
	c.column = f.sql[column.Start:column.End]
	c.key = f.canonical(column)
	if path := columnPath(column); path != nil {
		c.name = path.Children[len(path.Children)-1].Text
	}
	if column.Kind == "PathExpression" {
		if table, col, ok := sc.resolve(pathNames(column)); ok {
			c.source = &Source{Table: table.table, Column: col.name}
		}
	}
}

// columnPath is the column in a column side, such as o.day in
// DATE_TRUNC(o.day, MONTH).
func columnPath(n *node) *node {
	switch n.Kind {
	case "PathExpression":
		return n
	case "CastExpression":
		return columnPath(n.Children[0])
	case "ExtractExpression":
		return columnPath(n.Children[1])
	case "FunctionCall":
		for i, arg := range n.Children[1:] {
			if !isConstant(arg) && !isDatePart(n, i) {
				return columnPath(arg)
			}
		}
	}
	return nil
}

// canonical writes a column side the same way however it's spaced or
// capitalized, for a target's key.
func (f *googleFinder) canonical(n *node) string {
	var parts []string
	for _, c := range n.Children {
		parts = append(parts, f.canonical(c))
	}
	switch {
	case n.Kind == "Identifier":
		return strings.ToLower(n.Text)
	case n.Kind == "StringLiteral" || len(parts) == 0:
		return f.sql[n.Start:n.End]
	case n.Kind == "PathExpression":
		return strings.Join(parts, ".")
	case n.Kind == "FunctionCall":
		return parts[0] + "(" + strings.Join(parts[1:], ", ") + ")"
	}
	return strings.ToLower(n.Kind) + "(" + strings.Join(parts, ", ") + ")"
}

// boolCondition reads true/false tests: is_active IS TRUE, a bare is_active,
// and NOT is_active.
func (f *googleFinder) boolCondition(sc googleScope, n *node) (condition, bool) {
	var (
		column *node
		value  BoolValue
	)
	switch {
	case n.Kind == "BinaryExpression" && n.Op == "IS" && len(n.Children) == 2 && n.Children[1].Kind == "BooleanLiteral":
		is := strings.EqualFold(n.Children[1].Text, "true")
		// IS NOT TRUE is false or empty.
		column, value = n.Children[0], BoolValue{Value: is != n.Not, OrEmpty: n.Not}
	case n.Kind == "PathExpression":
		column, value = n, BoolValue{Value: true}
	case n.Kind == "UnaryExpression" && n.Op == "NOT" && n.Children[0].Kind == "PathExpression":
		column, value = n.Children[0], BoolValue{Value: false}
	default:
		return condition{}, false
	}
	side, ok := f.column(sc, column)
	if !ok || (side.kind != boolType && side.kind != unknownType) {
		return condition{}, false
	}
	c := condition{op: "is", kind: Boolean, boolean: value, typ: source.Bool}
	f.finish(&c, sc, n, column)
	return c, true
}

// columnSide is what the column side of a condition holds.
type columnSide struct {
	kind columnKind
	// typ is its type when that's known.
	typ source.Type
}

var googleTypes = map[string]columnSide{
	"DATE": {timeType, source.Date}, "DATETIME": {timeType, source.Clock}, "TIMESTAMP": {timeType, source.Moment},
	"INT64": {numberType, source.Int64}, "INT": {numberType, source.Int64}, "SMALLINT": {numberType, source.Int64},
	"INTEGER": {numberType, source.Int64}, "BIGINT": {numberType, source.Int64}, "TINYINT": {numberType, source.Int64},
	"BYTEINT": {numberType, source.Int64},
	"NUMERIC": {numberType, source.Decimal}, "DECIMAL": {numberType, source.Decimal}, "BIGNUMERIC": {numberType, source.Decimal},
	"BIGDECIMAL": {numberType, source.Decimal}, "FLOAT64": {numberType, source.Decimal},
	"BOOL": {boolType, source.Bool}, "BOOLEAN": {boolType, source.Bool}, "STRING": {textType, source.Text},
}

// sideOfType says what a type holds, from its name, such as STRING(20).
func sideOfType(t string) columnSide {
	name, _, _ := strings.Cut(strings.ToUpper(strings.TrimSpace(t)), "(")
	if side, ok := googleTypes[strings.TrimSpace(name)]; ok {
		return side
	}
	return columnSide{kind: otherType}
}

// What functions give. Those in sameAsColumn give what their column holds.
// Others aren't known, so the values say.
var (
	sameAsColumn = map[string]bool{
		"DATE_TRUNC": true, "DATETIME_TRUNC": true, "TIMESTAMP_TRUNC": true, "DATE_ADD": true, "DATE_SUB": true,
		"DATETIME_ADD": true, "DATETIME_SUB": true, "TIMESTAMP_ADD": true, "TIMESTAMP_SUB": true,
		"MAX": true, "MIN": true, "ANY_VALUE": true, "COALESCE": true, "IFNULL": true, "NULLIF": true,
	}
	functionTypes = map[string]string{
		"DATE": "DATE", "DATETIME": "DATETIME", "TIMESTAMP": "TIMESTAMP", "LAST_DAY": "DATE",
		"PARSE_DATE": "DATE", "PARSE_DATETIME": "DATETIME", "PARSE_TIMESTAMP": "TIMESTAMP",
		"TIMESTAMP_SECONDS": "TIMESTAMP", "TIMESTAMP_MILLIS": "TIMESTAMP", "TIMESTAMP_MICROS": "TIMESTAMP",
		"LOWER": "STRING", "UPPER": "STRING", "TRIM": "STRING", "LTRIM": "STRING", "RTRIM": "STRING", "SUBSTR": "STRING",
		"SUBSTRING": "STRING", "LEFT": "STRING", "RIGHT": "STRING", "CONCAT": "STRING", "REPLACE": "STRING",
		"REGEXP_EXTRACT": "STRING", "REGEXP_REPLACE": "STRING", "JSON_VALUE": "STRING", "JSON_EXTRACT_SCALAR": "STRING",
		"FORMAT": "STRING", "FORMAT_DATE": "STRING", "FORMAT_DATETIME": "STRING", "FORMAT_TIMESTAMP": "STRING", "STRING": "STRING",
		"COUNT": "INT64", "LENGTH": "INT64", "CHAR_LENGTH": "INT64", "BYTE_LENGTH": "INT64", "ARRAY_LENGTH": "INT64",
		"APPROX_COUNT_DISTINCT": "INT64", "DATE_DIFF": "INT64", "DATETIME_DIFF": "INT64", "TIMESTAMP_DIFF": "INT64",
		"UNIX_DATE": "INT64", "UNIX_SECONDS": "INT64", "UNIX_MILLIS": "INT64", "UNIX_MICROS": "INT64",
		"SUM": "NUMERIC", "AVG": "NUMERIC", "ROUND": "NUMERIC", "ABS": "NUMERIC",
		"REGEXP_CONTAINS": "BOOL", "STARTS_WITH": "BOOL", "ENDS_WITH": "BOOL",
	}
	// anyDatePart is what can come after a date in functions such as DATE_TRUNC.
	anyDatePart = map[string]bool{
		"MICROSECOND": true, "MILLISECOND": true, "SECOND": true, "MINUTE": true, "HOUR": true, "DAY": true, "DAYOFWEEK": true,
		"DAYOFYEAR": true, "WEEK": true, "ISOWEEK": true, "MONTH": true, "QUARTER": true, "YEAR": true, "ISOYEAR": true,
	}
)

// functionName is a call's function in uppercase, such as DATE_TRUNC.
func functionName(call *node) string {
	return strings.ToUpper(strings.Join(pathNames(call.Children[0]), "."))
}

// isDatePart reports whether a call's argument, counted from 0, is a part of a
// date rather than a column, such as MONTH or WEEK(MONDAY).
func isDatePart(call *node, i int) bool {
	if name := functionName(call); i == 0 || (!strings.HasSuffix(name, "_TRUNC") && !strings.HasSuffix(name, "_DIFF") && name != "LAST_DAY") {
		return false
	}
	arg := call.Children[i+1]
	switch arg.Kind {
	case "PathExpression":
		return len(arg.Children) == 1 && anyDatePart[strings.ToUpper(arg.Children[0].Text)]
	case "FunctionCall":
		return functionName(arg) == "WEEK"
	}
	return false
}

func isConstant(n *node) bool {
	switch n.Kind {
	case "StringLiteral", "IntLiteral", "FloatLiteral", "BooleanLiteral", "NumericLiteral", "BigNumericLiteral", "NullLiteral", "DateOrTimeLiteral":
		return true
	case "IntervalExpr", "UnaryExpression":
		return len(n.Children) > 0 && isConstant(n.Children[0])
	}
	return false
}

// column reads the column side of a condition: a column, a cast of one, or a
// function of one and constants, such as DATE_TRUNC(day, MONTH).
func (f *googleFinder) column(sc googleScope, n *node) (columnSide, bool) {
	switch n.Kind {
	case "PathExpression":
		names := pathNames(n)
		if _, col, ok := sc.resolve(names); ok {
			return sideOfType(col.typ), true
		}
		// BigQuery adds these columns to tables that are split by date.
		switch strings.ToUpper(names[len(names)-1]) {
		case "_PARTITIONTIME":
			return googleTypes["TIMESTAMP"], true
		case "_PARTITIONDATE":
			return googleTypes["DATE"], true
		case "_TABLE_SUFFIX":
			return googleTypes["STRING"], true
		}
		return columnSide{}, true
	case "CastExpression":
		if len(n.Children) < 2 {
			return columnSide{}, false
		}
		if _, ok := f.column(sc, n.Children[0]); !ok {
			return columnSide{}, false
		}
		return sideOfType(n.Children[1].Type), true
	case "ExtractExpression":
		// EXTRACT(part FROM column AT TIME ZONE zone)
		if len(n.Children) < 2 || (len(n.Children) == 3 && !isConstant(n.Children[2])) {
			return columnSide{}, false
		}
		if _, ok := f.column(sc, n.Children[1]); !ok {
			return columnSide{}, false
		}
		switch strings.ToUpper(f.sql[n.Children[0].Start:n.Children[0].End]) {
		case "DATE":
			return googleTypes["DATE"], true
		case "DATETIME":
			return googleTypes["DATETIME"], true
		case "TIME":
			return columnSide{kind: otherType}, true
		}
		return googleTypes["INT64"], true
	case "FunctionCall":
		var inner columnSide
		columns := 0
		for i, arg := range n.Children[1:] {
			if isConstant(arg) || isDatePart(n, i) {
				continue
			}
			side, ok := f.column(sc, arg)
			if !ok {
				return columnSide{}, false
			}
			inner = side
			columns++
		}
		if columns != 1 {
			return columnSide{}, false
		}
		name := functionName(n)
		if sameAsColumn[name] {
			return inner, true
		}
		if typ, ok := functionTypes[strings.TrimPrefix(name, "SAFE.")]; ok {
			return sideOfType(typ), true
		}
		return columnSide{}, true
	}
	return columnSide{}, false
}

// resolve finds the one synced table column that names are, such as
// o.device.category, where o is a table and category is a field of a record.
func (s googleScope) resolve(names []string) (googleTable, googleColumn, bool) {
	whole := strings.ToLower(strings.Join(names, "."))
	var (
		table  googleTable
		column googleColumn
		found  int
	)
	for _, t := range s.from {
		c, ok := t.columns[whole]
		if rest, isAlias := strings.CutPrefix(whole, t.alias+"."); !ok && isAlias {
			c, ok = t.columns[rest]
		}
		if ok {
			table, column = t, c
			found++
		}
	}
	return table, column, found == 1
}

// googleOperand reads the value side of a condition, and what type it has if
// it's a time. column is the column side's type, if that's known.
func googleOperand(n *node, column source.Type) (operand, source.Type) {
	v, typ := googleTime(n)
	// In a DATE column, "at least 30 days before today" is the last 30 days. In
	// others it isn't quite, since those have a time of day.
	if v.kind == relative && v.rel.trunc == Day && v.rel.offset && typ == source.Date && (column == source.Date || column == source.Unknown) {
		v.rel.trunc = ""
	}
	return operand{time: v, literal: googleLiteral(n)}, typ
}

// googleLiteral reads a constant that isn't a time, or gives nil.
func googleLiteral(n *node) *literal {
	switch n.Kind {
	case "StringLiteral":
		return &literal{Text, n.Text}
	case "NumericLiteral", "BigNumericLiteral":
		return numberLiteral(n.Children[0].Text)
	case "UnaryExpression":
		if n.Op == "-" || n.Op == "+" {
			if inner := googleLiteral(n.Children[0]); inner != nil && inner.kind == Number && !strings.HasPrefix(inner.text, "-") {
				return &literal{Number, strings.TrimPrefix(n.Op, "+") + inner.text}
			}
		}
	case "IntLiteral", "FloatLiteral":
		return numberLiteral(n.Text)
	case "BooleanLiteral":
		return &literal{Boolean, strings.ToLower(n.Text)}
	}
	return nil
}

func numberLiteral(text string) *literal {
	if !isNumber(text) {
		return nil // such as 0xFF
	}
	return &literal{Number, text}
}

// googleTime reads a time: a date in the SQL, or the current time, perhaps
// truncated or moved. It also gives its type, unless it's a plain string.
func googleTime(n *node) (value, source.Type) {
	if n.Kind == "StringLiteral" {
		if t, ok := parseTime(n.Text); ok {
			return value{kind: absolute, bound: t}, source.Unknown
		}
		return value{kind: plainString}, source.Unknown
	}
	if rel, typ, ok := googleRelative(n); ok {
		return value{kind: relative, rel: rel}, typ
	}
	switch n.Kind {
	case "DateOrTimeLiteral":
		return typedTime(n.Type, n.Children[0])
	case "CastExpression":
		if len(n.Children) >= 2 {
			return typedTime(n.Children[1].Type, n.Children[0])
		}
	case "FunctionCall":
		name := functionName(n)
		args := n.Children[1:]
		if len(args) == 1 {
			if v, typ := typedTime(name, args[0]); v.kind != notTime {
				return v, typ
			}
		}
		if day, ok := dateOf(args); ok && name == "DATE" {
			return value{kind: absolute, bound: day}, source.Date
		}
	}
	if typ, ok := timeExpression(n); ok {
		return value{kind: timeExpr}, typ
	}
	return value{}, source.Unknown
}

// typedTime reads DATE '2026-01-31', and the same as a cast or a function.
func typedTime(name string, n *node) (value, source.Type) {
	side := sideOfType(name)
	if side.kind != timeType || n.Kind != "StringLiteral" {
		return value{}, source.Unknown
	}
	if t, ok := parseTime(n.Text); ok {
		return value{kind: absolute, bound: t}, side.typ
	}
	return value{kind: timeExpr}, side.typ
}

// dateOf reads the numbers in DATE(2026, 1, 31).
func dateOf(args []*node) (string, bool) {
	if len(args) != 3 {
		return "", false
	}
	var parts [3]int
	for i, arg := range args {
		n, err := strconv.Atoi(arg.Text)
		if arg.Kind != "IntLiteral" || err != nil {
			return "", false
		}
		parts[i] = n
	}
	return parseTime(fmt.Sprintf("%04d-%02d-%02d", parts[0], parts[1], parts[2]))
}

// timeExpression reports whether n is a time that Glint can't put into words,
// and its type if that's clear. It has no columns, but has the current time or a
// typed one, such as TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 1 HOUR).
func timeExpression(n *node) (source.Type, bool) {
	anchored := false
	n.Walk(func(n *node) bool {
		switch n.Kind {
		case "FunctionCall":
			switch functionName(n) {
			case "CURRENT_DATE", "CURRENT_TIMESTAMP", "CURRENT_DATETIME":
				anchored = true
			}
		case "DateOrTimeLiteral":
			anchored = anchored || sideOfType(n.Type).kind == timeType
		}
		return !anchored
	})
	if !anchored || !fixed(n) {
		return source.Unknown, false
	}
	switch name := outerName(n); {
	case strings.HasPrefix(name, "TIMESTAMP"):
		return source.Moment, true
	case strings.HasPrefix(name, "DATETIME"):
		return source.Clock, true
	}
	return source.Unknown, true
}

// fixed reports whether n is the same for every row, as it is without columns
// and subqueries. Kinds of SQL it doesn't know count as different.
func fixed(n *node) bool {
	if isConstant(n) {
		return true
	}
	children := n.Children
	switch n.Kind {
	case "BinaryExpression", "UnaryExpression":
	case "IntervalExpr", "CastExpression":
		children = children[:1]
	case "ExtractExpression":
		children = children[1:]
	case "FunctionCall":
		for i, arg := range children[1:] {
			if !isDatePart(n, i) && !fixed(arg) {
				return false
			}
		}
		return true
	default:
		return false
	}
	for _, c := range children {
		if !fixed(c) {
			return false
		}
	}
	return true
}

func outerName(n *node) string {
	switch n.Kind {
	case "FunctionCall":
		return functionName(n)
	case "CastExpression":
		return strings.ToUpper(n.Children[1].Type)
	}
	return ""
}

// googleRelative reads the forms of the current time that can be put into words.
func googleRelative(n *node) (relTime, source.Type, bool) {
	no := func() (relTime, source.Type, bool) { return relTime{}, source.Unknown, false }
	switch n.Kind {
	case "BinaryExpression":
		// CURRENT_DATE() - 7, or - INTERVAL 7 DAY
		sign := map[string]int{"+": 1, "-": -1}[n.Op]
		if sign == 0 || len(n.Children) != 2 {
			return no()
		}
		base, typ, ok := googleRelative(n.Children[0])
		if !ok || base.offset {
			return no()
		}
		if days, err := strconv.Atoi(n.Children[1].Text); err == nil && n.Children[1].Kind == "IntLiteral" && typ == source.Date {
			base.count, base.unit, base.offset = sign*days, Day, true
			return base, typ, true
		}
		return moved(base, typ, sign, n.Children[1])
	case "CastExpression":
		if len(n.Children) < 2 {
			return no()
		}
		return converted(n.Children[0], sideOfType(n.Children[1].Type).typ)
	case "FunctionCall":
	default:
		return no()
	}

	name, args := functionName(n), n.Children[1:]
	switch name {
	case "CURRENT_DATE", "CURRENT_TIMESTAMP", "CURRENT_DATETIME":
		// Perhaps in a time zone.
		if len(args) > 1 || (len(args) == 1 && args[0].Kind != "StringLiteral") {
			return no()
		}
		if name == "CURRENT_DATE" {
			return relTime{trunc: Day}, source.Date, true
		}
		return relTime{}, sideOfType(strings.TrimPrefix(name, "CURRENT_")).typ, true
	case "DATE", "TIMESTAMP", "DATETIME":
		if len(args) == 0 || len(args) > 2 || (len(args) == 2 && args[1].Kind != "StringLiteral") {
			return no()
		}
		return converted(args[0], sideOfType(name).typ)
	case "DATE_SUB", "DATE_ADD", "TIMESTAMP_SUB", "TIMESTAMP_ADD", "DATETIME_SUB", "DATETIME_ADD":
		if len(args) != 2 {
			return no()
		}
		base, typ, ok := googleRelative(args[0])
		if !ok || base.offset {
			return no()
		}
		sign := 1
		if strings.HasSuffix(name, "_SUB") {
			sign = -1
		}
		return moved(base, typ, sign, args[1])
	case "DATE_TRUNC", "TIMESTAMP_TRUNC", "DATETIME_TRUNC":
		if len(args) < 2 || len(args) > 3 || (len(args) == 3 && args[2].Kind != "StringLiteral") {
			return no()
		}
		inner, typ, ok := googleRelative(args[0])
		if !ok {
			return no()
		}
		unit := truncUnit(args[1])
		switch {
		case unit == "" || (inner.trunc != "" && inner.trunc != Day):
			return relTime{odd: true}, typ, true
		// The start of last month is the same as the start of this one, a month back.
		case inner.offset && inner.unit != unit:
			return no()
		}
		inner.trunc = unit
		return inner, typ, true
	}
	return no()
}

// moved adds an interval, such as INTERVAL 30 DAY, to a time.
func moved(base relTime, typ source.Type, sign int, interval *node) (relTime, source.Type, bool) {
	if interval.Kind != "IntervalExpr" || len(interval.Children) != 2 {
		return relTime{}, source.Unknown, false
	}
	count, err := strconv.Atoi(interval.Children[0].Text)
	unit, ok := map[string]Unit{"DAY": Day, "WEEK": Week, "MONTH": Month, "QUARTER": Quarter, "YEAR": Year}[strings.ToUpper(interval.Children[1].Text)]
	if err != nil || interval.Children[0].Kind != "IntLiteral" || !ok {
		return relTime{}, source.Unknown, false
	}
	base.count, base.unit, base.offset = sign*count, unit, true
	return base, typ, true
}

// converted reads the current time turned into another type. Turning it into a
// date starts its day. A date turned into a time is its midnight.
func converted(n *node, to source.Type) (relTime, source.Type, bool) {
	rel, _, ok := googleRelative(n)
	if !ok || to == source.Unknown {
		return relTime{}, source.Unknown, false
	}
	if to == source.Date && rel.trunc == "" {
		if rel.offset {
			return relTime{}, source.Unknown, false
		}
		rel.trunc = Day
	}
	return rel, to, true
}

// truncUnit reads the part in DATE_TRUNC(…, part), or gives "" for one that
// Glint has no word for. WEEK is one: it starts on Sunday, and Glint's weeks
// start on Monday, as ISOWEEK and WEEK(MONDAY) do.
func truncUnit(n *node) Unit {
	if n.Kind == "FunctionCall" && functionName(n) == "WEEK" && len(n.Children) == 2 &&
		n.Children[1].Kind == "PathExpression" && strings.EqualFold(pathNames(n.Children[1])[0], "MONDAY") {
		return Week
	}
	if n.Kind != "PathExpression" {
		return ""
	}
	return map[string]Unit{"DAY": Day, "ISOWEEK": Week, "MONTH": Month, "QUARTER": Quarter, "YEAR": Year}[strings.ToUpper(pathNames(n)[0])]
}
