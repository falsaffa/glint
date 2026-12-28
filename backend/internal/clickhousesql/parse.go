package clickhousesql

import (
	"cmp"
	"errors"
	"fmt"
	"reflect"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"

	"github.com/AfterShip/clickhouse-sql-parser/parser"
)

// This file is Glint's own code around the parser, which is written by hand and
// differs from ClickHouse in places. It hides from the parser what it can't
// read, and takes positions from the SQL's tokens, since the parser's only say
// about where something is.

const (
	// maxLength is the longest SQL to parse, which is the most that ClickHouse takes.
	maxLength = 128 << 10
	// maxNesting is how deep brackets can go. The parser calls itself for each,
	// and running out of room for that would stop the server.
	maxNesting = 250
	// maxIntervals is how many times INTERVAL can come up, since the parser reads
	// everything after one again when it turns out to be a name.
	maxIntervals = 500
	// maxPasses is how many times Read checks its places, once for each level of
	// subqueries. Those deeper than that have no conditions.
	maxPasses = 20
)

// Query is SQL that was read.
type Query struct {
	SQL        string
	Tokens     []Token
	Statements []parser.Expr
	conditions map[parser.Expr][]Condition
}

// Read reads sql, and where its conditions are. ClickHouse accepts some SQL that
// this doesn't.
func Read(sql string) (*Query, error) {
	if len(sql) > maxLength {
		return nil, errors.New("it's too long")
	}
	statements, err := parse(sql)
	if err != nil {
		return nil, err
	}
	q := &Query{SQL: sql, Tokens: Tokens(sql), Statements: statements, conditions: map[parser.Expr][]Condition{}}
	q.place()
	for _, statement := range statements {
		Walk(statement, func(e parser.Expr) bool {
			if name, ok := e.(*parser.Ident); ok {
				unescape(name)
			}
			return true
		})
	}
	return q, nil
}

// unescape gives a name in quotes as ClickHouse knows it, since the parser
// leaves its escapes in.
func unescape(name *parser.Ident) {
	quote := "`"
	switch name.QuoteType {
	case parser.BackTicks:
	case parser.DoubleQuote:
		quote = `"`
	default:
		return
	}
	if strings.ContainsAny(name.Name, quote+`\`) {
		if tokens := Tokens(quote + name.Name + quote); len(tokens) == 1 {
			name.Name = tokens[0].Value()
		}
	}
}

// Conditions are those in a clause of the query, also inside parentheses. There
// are none when it isn't sure where every one of them is.
func (q *Query) Conditions(c Clause) []Condition { return q.conditions[c.Expr] }

func parse(sql string) (statements []parser.Expr, err error) {
	tokens := Tokens(sql)
	depth, intervals := 0, 0
	for _, t := range tokens {
		if depth += t.Nesting(); depth > maxNesting {
			return nil, errors.New("its brackets go too deep")
		}
		if t.Is("INTERVAL") {
			intervals++
		}
	}
	if intervals > maxIntervals {
		return nil, errors.New("it has too many intervals")
	}
	defer func() {
		if recover() != nil {
			statements, err = nil, errors.New("the parser stopped")
		}
	}()
	statements, err = parser.NewParser(simpler(sql, tokens)).ParseStmts()
	var at *parser.ParseError
	if errors.As(err, &at) {
		return nil, fmt.Errorf("something on line %d", at.Line)
	}
	return statements, err
}

var interval = regexp.MustCompile(`(?i)^' *(\d+) +(second|minute|hour|day|week|month|quarter|year)s? *'$`)

// simpler is sql for the parser. What the parser can't read, and doesn't matter
// to filters, is left out or replaced by what it can. Everything stays in its
// place.
func simpler(sql string, tokens []Token) string {
	// Comments go, as the parser doesn't know all kinds.
	out := []byte(sql)
	at := 0
	blank := func(end int) {
		for ; at < end; at++ {
			if out[at] != '\n' {
				out[at] = ' '
			}
		}
	}
	for _, t := range tokens {
		blank(t.Start)
		at = t.End
	}
	blank(len(out))

	put := func(first, last int, text string) {
		from, to := tokens[first].Start, tokens[last].End
		copy(out[from:to], text+strings.Repeat(" ", to-from-len(text)))
	}
	is := func(i int, words ...string) bool {
		for n, w := range words {
			if i+n >= len(tokens) || !tokens[i+n].Is(w) && (tokens[i+n].Kind != Symbol || tokens[i+n].Text != w) {
				return false
			}
		}
		return true
	}
	isText := func(i int) bool { return i < len(tokens) && tokens[i].Kind == String }

	// ordering says, for each bracket that's open, whether an ORDER BY is.
	ordering := []bool{false}
	for i := range tokens {
		top := len(ordering) - 1
		switch {
		case tokens[i].Nesting() > 0:
			ordering = append(ordering, false)
		case tokens[i].Nesting() < 0 && top > 0:
			ordering = ordering[:top]
		case is(i, "ORDER", "BY"):
			ordering[top] = true
		case is(i, "SELECT"):
			ordering[top] = false
		case ordering[top] && (is(i, "NULLS", "FIRST") || is(i, "NULLS", "LAST") || is(i, "COLLATE") && isText(i+1)):
			put(i, i+1, "")
		case is(i, "WITH", "RECURSIVE") && i+2 < len(tokens) && !is(i+2, "AS") && !is(i+2, ","):
			put(i+1, i+1, "")
		case is(i, "AS", "MATERIALIZED", "("):
			put(i+1, i+1, "")
		case is(i, "IS", "NOT", "DISTINCT", "FROM"):
			put(i, i+3, "=")
		case is(i, "IS", "DISTINCT", "FROM"):
			put(i, i+2, "!=")
		case is(i, "IS", "TRUE"), is(i, "IS", "FALSE"):
			put(i, i, "=")
		case is(i, "IS", "NOT", "TRUE"), is(i, "IS", "NOT", "FALSE"):
			put(i, i+1, "!=")
		case is(i, "<", "=", ">") && tokens[i].End == tokens[i+1].Start && tokens[i+1].End == tokens[i+2].Start:
			put(i, i+2, "=")
		case (is(i, "TIMESTAMP") || is(i, "DATE")) && isText(i+1):
			put(i, i, "")
		case is(i, "INTERVAL") && isText(i+1):
			if m := interval.FindStringSubmatch(tokens[i+1].Text); m != nil {
				put(i+1, i+1, " "+m[1]+" "+m[2])
			}
		case is(i, "FETCH", "FIRST"), is(i, "FETCH", "NEXT"):
			for j := i; j < min(i+6, len(tokens)); j++ {
				if is(j, "ONLY") {
					put(i, j, "")
				}
			}
		// The names in (SELECT …) AS t(a, b).
		case i > 0 && is(i-1, ")", "AS") && i+2 < len(tokens) && tokens[i+1].Kind == Word && is(i+2, "("):
			if j := closing(tokens, i+2); j > 0 {
				put(i+2, j, "")
			}
		case is(i, "AT", "TIME", "ZONE") && isText(i+3):
			put(i, i+3, "")
		case i > 0 && is(i-1, ")", "FILTER", "(", "WHERE"):
			if j := closing(tokens, i+1); j > 0 {
				put(i, j, "")
			}
		case i > 1 && is(i-2, "OFFSET") && (is(i, "ROWS") || is(i, "ROW")):
			put(i, i, "")
		}
	}
	return string(out)
}

// closing is the bracket that closes the one at i, or -1.
func closing(tokens []Token, i int) int {
	depth := 0
	for ; i < len(tokens); i++ {
		if depth += tokens[i].Nesting(); depth == 0 {
			return i
		}
	}
	return -1
}

// Unwrapped are tokens without the parentheses around all of them.
func Unwrapped(tokens []Token) []Token {
	for len(tokens) > 2 && tokens[0].Text == "(" && closing(tokens, 0) == len(tokens)-1 {
		tokens = tokens[1 : len(tokens)-1]
	}
	return tokens
}

// Same reports whether text, on its own, is the expression e.
func Same(text string, e parser.Expr) bool {
	q, err := Read("SELECT " + text)
	if err != nil || len(q.Statements) != 1 {
		return false
	}
	query, ok := q.Statements[0].(*parser.SelectQuery)
	return ok && len(query.SelectItems) == 1 && query.SelectItems[0].Alias == nil && parser.Format(query.SelectItems[0].Expr) == parser.Format(e)
}

// Walk calls visit for e and everything under it. When visit returns false, it
// skips what's under that part.
func Walk(e parser.Expr, visit func(parser.Expr) bool) { walk(reflect.ValueOf(e), visit) }

func walk(v reflect.Value, visit func(parser.Expr) bool) {
	switch v.Kind() {
	case reflect.Interface:
		walk(v.Elem(), visit)
	case reflect.Slice:
		for i := range v.Len() {
			walk(v.Index(i), visit)
		}
	case reflect.Pointer:
		if v.IsNil() || v.Elem().Kind() != reflect.Struct {
			return
		}
		if e, ok := v.Interface().(parser.Expr); ok && !visit(e) {
			return
		}
		for i := range v.Elem().NumField() {
			walk(v.Elem().Field(i), visit)
		}
	}
}

// Bare is an expression without the parentheses around it, and without the list
// of one that the parser puts some in.
func Bare(e parser.Expr) parser.Expr {
	for {
		switch n := e.(type) {
		case *parser.ColumnExpr:
			if n.Alias != nil {
				return e
			}
			e = n.Expr
		case *parser.ColumnExprList:
			if len(n.Items) != 1 || n.HasDistinct || n.HasTrailingComma {
				return e
			}
			e = n.Items[0]
		case *parser.ParamExprList:
			if n.ColumnArgList != nil || n.Items == nil || len(n.Items.Items) != 1 || n.Items.HasDistinct || n.Items.HasTrailingComma {
				return e
			}
			e = n.Items
		default:
			return e
		}
	}
}

// Clause is a WHERE, PREWHERE, HAVING, or ON, by its Keyword.
type Clause struct {
	Keyword string
	Expr    parser.Expr
}

// Condition is one of the conditions that AND joins in a clause.
type Condition struct {
	Expr   parser.Expr
	Tokens []Token
}

// Start is where the condition starts, in bytes.
func (c Condition) Start() int { return c.Tokens[0].Start }

// End is where it ends.
func (c Condition) End() int { return c.Tokens[len(c.Tokens)-1].End }

// placed is a clause and where its conditions are.
type placed struct {
	Clause
	conditions []Condition
}

func (p placed) start() int { return p.conditions[0].Start() }
func (p placed) end() int   { return p.conditions[len(p.conditions)-1].End() }

// place finds where the conditions of every clause are, and checks them.
func (q *Query) place() {
	var waiting []placed
	for _, statement := range q.Statements {
		for _, clause := range Clauses(statement) {
			inside, ok := clause.tokens(q.Tokens)
			if !ok {
				continue
			}
			if conditions, ok := split(clause.Expr, inside); ok {
				waiting = append(waiting, placed{clause, conditions})
			}
		}
	}
	// The outer ones come first.
	slices.SortFunc(waiting, func(a, b placed) int {
		return cmp.Or(cmp.Compare(a.start(), b.start()), cmp.Compare(b.end(), a.end()))
	})
	alone := 50
	for range maxPasses {
		if len(waiting) == 0 {
			return
		}
		// Those inside another wait for the next pass.
		var together, inside []placed
		end := -1
		for _, p := range waiting {
			if p.start() < end {
				inside = append(inside, p)
				continue
			}
			together, end = append(together, p), p.end()
		}
		waiting = inside
		if q.check(together) {
			continue
		}
		// One of them is wrong.
		for _, p := range together {
			if alone--; alone >= 0 {
				q.check([]placed{p})
			}
		}
	}
}

const marker = "glint_marker"

// check keeps the clauses that are placed right: with a marker instead of each
// condition, the SQL has to read the same, but for them. It returns false if the
// SQL can't be read then.
func (q *Query) check(clauses []placed) bool {
	var marked strings.Builder
	at := 0
	for i, p := range clauses {
		for j, c := range p.conditions {
			fmt.Fprintf(&marked, "%s(%s%d = %d)", q.SQL[at:c.Start()], marker, i, j)
			at = c.End()
		}
	}
	marked.WriteString(q.SQL[at:])
	statements, err := parse(marked.String())
	if err != nil {
		return false
	}
	for _, statement := range statements {
		for _, c := range Clauses(statement) {
			i, n := markers(c.Expr)
			if n > 0 && i < len(clauses) && n == len(clauses[i].conditions) && c.Keyword == clauses[i].Keyword {
				q.conditions[clauses[i].Expr] = clauses[i].conditions
			}
		}
	}
	return true
}

// markers says which clause a clause has the markers of, and how many. It's
// none unless they're all it has, and in order.
func markers(e parser.Expr) (clause, n int) {
	parts := flat(e)
	for i, part := range parts {
		b, ok := part.(*parser.BinaryOperation)
		if !ok || b.Operation != "=" {
			return 0, 0
		}
		name, _ := b.LeftExpr.(*parser.Ident)
		number, _ := b.RightExpr.(*parser.NumberLiteral)
		if name == nil || number == nil || number.Literal != strconv.Itoa(i) {
			return 0, 0
		}
		digits, ok := strings.CutPrefix(name.Name, marker)
		of, err := strconv.Atoi(digits)
		if !ok || err != nil || of < 0 || i > 0 && of != clause {
			return 0, 0
		}
		clause = of
	}
	return clause, len(parts)
}

func flat(e parser.Expr) []parser.Expr {
	var out []parser.Expr
	for _, part := range conjuncts(e) {
		if isGroup(part) {
			out = append(out, flat(Bare(part))...)
		} else {
			out = append(out, part)
		}
	}
	return out
}

// Clauses are those of e and everything under it.
func Clauses(e parser.Expr) []Clause {
	var out []Clause
	Walk(e, func(e parser.Expr) bool {
		switch n := e.(type) {
		case *parser.SelectQuery:
			if n.Prewhere != nil {
				out = append(out, Clause{"PREWHERE", n.Prewhere.Expr})
			}
			if n.Where != nil {
				out = append(out, Clause{"WHERE", n.Where.Expr})
			}
			if n.Having != nil {
				out = append(out, Clause{"HAVING", n.Having.Expr})
			}
		case *parser.OnClause:
			if on, ok := On(n); ok {
				out = append(out, on)
			}
		}
		return true
	})
	return out
}

// On is a join's condition. The parser puts more tables after a comma in it too.
func On(n *parser.OnClause) (Clause, bool) {
	if n.On == nil || len(n.On.Items) == 0 {
		return Clause{}, false
	}
	return Clause{"ON", n.On.Items[0]}, true
}

// conjuncts are the expressions that AND joins in e, without looking inside
// parentheses.
func conjuncts(e parser.Expr) []parser.Expr {
	// HAVING's is inside a list of one.
	for {
		n, ok := e.(*parser.ColumnExpr)
		if !ok || n.Alias != nil {
			break
		}
		e = n.Expr
	}
	if n, ok := e.(*parser.ColumnExprList); ok && Bare(e) != e {
		return conjuncts(n.Items[0])
	}
	// The left side is as deep as there are conditions.
	var right []parser.Expr
	for {
		b, ok := e.(*parser.BinaryOperation)
		if !ok || !strings.EqualFold(string(b.Operation), "AND") {
			break
		}
		right = append(right, b.RightExpr)
		e = b.LeftExpr
	}
	out := []parser.Expr{e}
	for i := len(right) - 1; i >= 0; i-- {
		out = append(out, conjuncts(right[i])...)
	}
	return out
}

// isGroup reports whether e is conditions in parentheses that can be looked at
// one by one.
func isGroup(e parser.Expr) bool {
	if _, ok := e.(*parser.ParamExprList); !ok {
		return false
	}
	inside := Bare(e)
	if inside == e {
		return false
	}
	switch n := inside.(type) {
	case *parser.BinaryOperation:
		return !strings.EqualFold(string(n.Operation), "OR") && n.Operation != parser.TokenKindArrow
	case *parser.TernaryOperation, *parser.ColumnExpr, *parser.ColumnExprList, *parser.ParamExprList:
		return false
	}
	return true
}

// split gives each condition in e its tokens.
func split(e parser.Expr, tokens []Token) ([]Condition, bool) {
	parts := conjuncts(e)
	var pieces [][]Token
	start, depth, between, cases := 0, 0, 0, 0
	for i, t := range tokens {
		if depth += t.Nesting(); depth < 0 {
			return nil, false
		}
		switch {
		case depth > 0:
		case t.Is("CASE"):
			cases++
		case t.Is("END") && cases > 0:
			cases--
		case cases > 0:
		case t.Is("BETWEEN"):
			between++
		case t.Is("AND") && between > 0:
			between--
		// Otherwise it's the function and(…).
		case t.Is("AND") && i > start:
			pieces = append(pieces, tokens[start:i])
			start = i + 1
		}
	}
	pieces = append(pieces, tokens[start:])
	if depth != 0 || len(pieces) != len(parts) {
		return nil, false
	}
	var out []Condition
	for i, piece := range pieces {
		if len(piece) == 0 {
			return nil, false
		}
		if !isGroup(parts[i]) {
			out = append(out, Condition{parts[i], piece})
			continue
		}
		// Bare takes off every pair around it.
		inside, ok := split(Bare(parts[i]), Unwrapped(piece))
		if !ok {
			return nil, false
		}
		out = append(out, inside...)
	}
	return out, true
}

// Words that can come after a clause.
var (
	afterClause = map[string]bool{
		"GROUP": true, "ORDER": true, "HAVING": true, "WINDOW": true, "QUALIFY": true, "LIMIT": true, "OFFSET": true, "FETCH": true,
		"SETTINGS": true, "UNION": true, "EXCEPT": true, "INTERSECT": true, "FORMAT": true, "INTO": true, "WHERE": true, "PREWHERE": true, "WITH": true,
	}
	afterOn = map[string]bool{
		"JOIN": true, "LEFT": true, "RIGHT": true, "INNER": true, "FULL": true, "CROSS": true, "ANY": true, "ALL": true, "ASOF": true, "SEMI": true,
		"ANTI": true, "GLOBAL": true, "LOCAL": true, "ARRAY": true, "PASTE": true, "NATURAL": true,
	}
)

// tokens are those of the clause, without its keyword.
func (c Clause) tokens(tokens []Token) ([]Token, bool) {
	if len(tokens) == 0 {
		return nil, false
	}
	// at is the token that has a position, or the next one.
	at := func(pos parser.Pos) int {
		i := sort.Search(len(tokens), func(i int) bool { return tokens[i].End > int(pos) })
		return min(i, len(tokens)-1)
	}
	parts := conjuncts(c.Expr)
	first := at(parts[0].Pos())
	for first > 0 && !tokens[first-1].Is(c.Keyword) {
		first--
		for _, other := range []string{"WHERE", "PREWHERE", "HAVING", "ON", "SELECT"} {
			if tokens[first].Is(other) && other != c.Keyword {
				return nil, false
			}
		}
	}
	if first == 0 {
		return nil, false
	}
	// It reaches at least here. A name can look like what comes after a clause.
	last := at(parts[len(parts)-1].End() - 1)
	end, depth := first, 0
	for ; end < len(tokens); end++ {
		t := tokens[end]
		if depth += t.Nesting(); depth < 0 {
			break
		}
		if depth == 0 && end > last && t.Kind == Symbol && (t.Text == ";" || t.Text == ",") {
			break
		}
		if word := strings.ToUpper(t.Text); depth == 0 && end > last && t.Kind == Word && (afterClause[word] || c.Keyword == "ON" && afterOn[word]) {
			break
		}
	}
	if end <= last || end == first {
		return nil, false
	}
	return tokens[first:end], true
}

// Sides are the tokens on each side of a comparison, and its operator, such as
// >= or NOT IN. It fails unless there's exactly one, and no OR.
func (c Condition) Sides() (left []Token, operator string, right []Token, ok bool) {
	depth, cases := 0, 0
	from, to := -1, -1
	for i, t := range c.Tokens {
		before := depth
		depth += t.Nesting()
		switch {
		case before > 0 || depth > 0:
			continue
		case t.Is("CASE"):
			cases++
		case t.Is("END") && cases > 0:
			cases--
		}
		if cases > 0 || i == 0 {
			continue
		}
		switch {
		case t.Is("OR"), t.Text == "?":
			return nil, "", nil, false
		case !isOperator(t):
		case from < 0:
			from, to = i, i+1
		case i == to:
			to++
		default:
			return nil, "", nil, false
		}
	}
	if from < 0 || to == len(c.Tokens) {
		return nil, "", nil, false
	}
	for i := from; i < to; i++ {
		// Symbols that touch are one operator.
		if t := c.Tokens[i]; i > from && (t.Kind == Word || c.Tokens[i-1].Kind == Word || c.Tokens[i-1].End != t.Start) {
			operator += " "
		}
		operator += strings.ToUpper(c.Tokens[i].Text)
	}
	return c.Tokens[:from], operator, c.Tokens[to:], true
}

func isOperator(t Token) bool {
	if t.Kind == Symbol {
		return strings.Contains("=!<>", t.Text)
	}
	for _, word := range []string{"IN", "NOT", "GLOBAL", "LIKE", "ILIKE", "REGEXP", "BETWEEN", "IS"} {
		if t.Is(word) {
			return true
		}
	}
	return false
}
