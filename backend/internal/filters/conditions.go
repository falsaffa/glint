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
		i := slices.IndexFunc(groups, func(g []condition) bool { return g[0].key == c.key && g[0].kind == c.kind })
		if i < 0 {
			groups = append(groups, []condition{c})
		} else {
			groups[i] = append(groups[i], c)
		}
	}
	keys := map[string]bool{}
	for _, g := range groups {
		key := sc.key + "/" + name + "/" + g[0].key
		// The same column with conditions of two kinds is two targets. The second gets its kind in its key.
		if keys[key] {
			key += "#" + string(g[0].kind)
		}
		keys[key] = true
		t := Target{Key: key, Place: place, Column: g[0].column, ColumnName: g[0].name, Kind: g[0].kind, Source: g[0].source}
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
		f.targets = append(f.targets, t)
	}
}

// conjuncts are the conditions joined by AND at the top of a clause. Those
// inside OR, NOT, or CASE aren't, because changing them would change what the
// rest of the expression means. A NOT on its own column, such as NOT
// is_active, is a condition itself: see boolCondition.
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

var flipped = map[string]string{"=": "=", "<>": "<>", "<": ">", "<=": ">=", ">": "<", ">=": "<="}

func (f *finder) condition(sc scope, node *pg.Node) (condition, bool) {
	if c, ok := f.boolCondition(sc, node); ok {
		return c, true
	}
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
	case pg.A_Expr_Kind_AEXPR_IN:
		c.op = map[string]string{"=": "in", "<>": "not in"}[c.op]
		valueNodes = e.Rexpr.GetList().GetItems()
		if c.op == "" || len(valueNodes) == 0 {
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
	c.source = f.source(sc, e.Lexpr)
	if !ok && flipped[c.op] != "" {
		col, ok = f.column(sc, e.Rexpr)
		c.name = columnName(e.Rexpr)
		c.source = f.source(sc, e.Rexpr)
		valueNodes = []*pg.Node{e.Lexpr}
		c.op = flipped[c.op]
		columnTokens = f.tokensIn(int(f.tokens[operator].End), span.End)
	}
	if !ok || col == otherType || len(columnTokens) == 0 || !readValues(&c, col, valueNodes) {
		return condition{}, false
	}
	f.finish(&c, span, columnTokens)
	return c, true
}

// finish records where a condition is and what its column side is.
func (f *finder) finish(c *condition, span Span, columnTokens []*pg.ScanToken) {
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
}

// The comparisons each kind offers. Dates keep their own rules, in readValues.
var kindOps = map[Kind]map[string]bool{
	Text:    {"=": true, "<>": true, "in": true, "not in": true},
	Number:  {"=": true, "<>": true, "<": true, "<=": true, ">": true, ">=": true, "between": true, "in": true},
	Boolean: {"=": true, "<>": true},
}

// readValues reads a condition's values and works out its kind: from the
// column's type when the schema says, and otherwise from the values.
func readValues(c *condition, col columnKind, nodes []*pg.Node) bool {
	if (col == timeType || col == unknownType) && c.op != "<>" && c.op != "in" && c.op != "not in" {
		var values []value
		for _, n := range nodes {
			v := readValue(n)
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
	for _, n := range nodes {
		lit, ok := readLiteral(n)
		if !ok {
			return false
		}
		kind, text, ok := literalKind(lit, col)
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

// readLiteral reads a constant, perhaps cast, such as 'paid', 5, true, or '5'::int.
func readLiteral(node *pg.Node) (literal, bool) {
	cast := otherType
	if tc := node.GetTypeCast(); tc != nil {
		cast = kindOfType(typeName(tc.TypeName))
		node = tc.Arg
	}
	c := node.GetAConst()
	if c == nil || c.Isnull {
		return literal{}, false
	}
	var lit literal
	switch {
	case c.GetIval() != nil:
		lit = literal{Number, strconv.Itoa(int(c.GetIval().Ival))}
	case c.GetFval() != nil:
		lit = literal{Number, c.GetFval().Fval}
	case c.GetBoolval() != nil:
		lit = literal{Boolean, strconv.FormatBool(c.GetBoolval().Boolval)}
	case c.GetSval() != nil:
		lit = literal{Text, c.GetSval().Sval}
	default:
		return literal{}, false
	}
	// A cast says what the constant is: '5'::int is a number.
	switch cast {
	case textType:
		return literal{Text, lit.text}, true
	case numberType:
		return literal{Number, lit.text}, isNumber(lit.text)
	case boolType:
		b, ok := readBool(lit.text)
		return literal{Boolean, strconv.FormatBool(b)}, ok
	case otherType:
		return lit, true
	}
	return literal{}, false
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

// boolCondition reads true/false tests: is_active IS TRUE, a bare is_active,
// and NOT is_active.
func (f *finder) boolCondition(sc scope, node *pg.Node) (condition, bool) {
	var (
		column *pg.Node
		value  BoolValue
		// where the column side ends, or -1 when it runs to the end
		endsAt = -1
		not    = false
	)
	switch {
	case node.GetBooleanTest() != nil:
		test := node.GetBooleanTest()
		column = test.Arg
		switch test.Booltesttype {
		case pg.BoolTestType_IS_TRUE:
			value = BoolValue{Value: true}
		case pg.BoolTestType_IS_NOT_FALSE:
			value = BoolValue{Value: true, OrEmpty: true}
		case pg.BoolTestType_IS_FALSE:
			value = BoolValue{Value: false}
		case pg.BoolTestType_IS_NOT_TRUE:
			value = BoolValue{Value: false, OrEmpty: true}
		default:
			return condition{}, false
		}
		endsAt = int(test.Location)
	case node.GetColumnRef() != nil:
		column, value = node, BoolValue{Value: true}
	case node.GetBoolExpr() != nil:
		b := node.GetBoolExpr()
		if b.Boolop != pg.BoolExprType_NOT_EXPR || len(b.Args) != 1 || b.Args[0].GetColumnRef() == nil {
			return condition{}, false
		}
		column, value, not = b.Args[0], BoolValue{Value: false}, true
	default:
		return condition{}, false
	}
	col, ok := f.column(sc, column)
	if !ok || (col != boolType && col != unknownType) {
		return condition{}, false
	}
	span, ok := f.span(node, false)
	if !ok {
		return condition{}, false
	}
	tokens := f.tokensIn(span.Start, span.End)
	switch {
	case endsAt >= 0:
		op := f.tokenAt(endsAt)
		if op < 0 {
			return condition{}, false
		}
		tokens = f.tokensIn(span.Start, int(f.tokens[op].Start))
	case not && len(tokens) > 0:
		tokens = tokens[1:]
	}
	if len(tokens) == 0 {
		return condition{}, false
	}
	c := condition{op: "is", kind: Boolean, boolean: value, name: columnName(column), source: f.source(sc, column)}
	f.finish(&c, span, tokens)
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
	textType
	numberType
	boolType
	// otherType is a type no filter works with, such as jsonb.
	otherType
)

var typeSize = regexp.MustCompile(`\([^)]*\)`)

// kindOfType says what kind of value a type holds, from its name as
// format_type writes it or as a cast names it: "character varying(20)" or "int4".
func kindOfType(t string) columnKind {
	t = strings.Join(strings.Fields(typeSize.ReplaceAllString(strings.ToLower(t), "")), " ")
	switch {
	case t == "":
		return otherType
	case strings.HasSuffix(t, "[]"):
		return otherType
	case isTimeType(t):
		return timeType
	}
	switch t {
	case "boolean", "bool":
		return boolType
	case "smallint", "integer", "bigint", "int", "int2", "int4", "int8", "numeric", "decimal", "real",
		"double precision", "float", "float4", "float8":
		return numberType
	case "text", "character varying", "varchar", "character", "char", "bpchar", "citext", "uuid", "name":
		return textType
	case "json", "jsonb", "bytea", "interval", "time", "timetz", "time without time zone", "time with time zone",
		"xml", "inet", "cidr", "macaddr", "money", "point", "tsvector", "tsquery", "oid":
		return otherType
	}
	// Enums and domains, by their own names.
	return textType
}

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
		return kindOfType(typeName(cast.TypeName)), true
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
		case "count", "length", "char_length", "octet_length", "date_part", "extract", "round", "abs":
			return numberType, true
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
	_, _, typ, ok := f.resolve(sc, ref)
	if !ok {
		return unknownType
	}
	return kindOfType(typ)
}

// source is the synced table column that node is, if it's a plain column.
func (f *finder) source(sc scope, node *pg.Node) *Source {
	ref := node.GetColumnRef()
	if ref == nil {
		return nil
	}
	table, column, _, ok := f.resolve(sc, ref)
	if !ok {
		return nil
	}
	return &Source{Table: table, Column: column}
}

// resolve finds the one synced table column that ref names, and its type.
func (f *finder) resolve(sc scope, ref *pg.ColumnRef) (Table, string, string, bool) {
	var names []string
	for _, field := range ref.Fields {
		names = append(names, field.GetString_().GetSval())
	}
	if len(names) == 0 {
		return Table{}, "", "", false
	}
	col := names[len(names)-1]
	type match struct {
		table Table
		typ   string
	}
	var found []match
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
			return Table{}, "", "", false
		}
		table, columns, known := f.lookup(sc, rv)
		if !known {
			return Table{}, "", "", false
		}
		if typ, ok := columns[col]; ok {
			found = append(found, match{table, typ})
		}
	}
	if len(found) != 1 {
		return Table{}, "", "", false
	}
	return found[0].table, col, found[0].typ, true
}

func (f *finder) lookup(sc scope, rv *pg.RangeVar) (Table, map[string]string, bool) {
	if rv.Schemaname == "" && sc.ctes[rv.Relname] {
		return Table{}, nil, false
	}
	if rv.Schemaname != "" {
		t := Table{rv.Schemaname, rv.Relname}
		columns, ok := f.tables[t]
		return t, columns, ok
	}
	if columns, ok := f.tables[Table{"public", rv.Relname}]; ok {
		return Table{"public", rv.Relname}, columns, true
	}
	var (
		match   map[string]string
		matched Table
	)
	for t, columns := range f.tables {
		if t.Name == rv.Relname {
			if match != nil {
				return Table{}, nil, false
			}
			match, matched = columns, t
		}
	}
	return matched, match, match != nil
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
