package filters

import (
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/falsaffa/glint/backend/internal/pipeline"
	"github.com/falsaffa/glint/backend/internal/source"
)

// Mongo is MongoDB's aggregation pipelines, written as JSON, which aren't SQL
// but have conditions in the same places: $match takes the place of WHERE.
const Mongo Dialect = "mongodb"

// Skipped is a condition Glint read and doesn't offer as a filter, with why,
// for the Filters tab. Only MongoDB's are listed for now: SQL's types are sure.
type Skipped struct {
	Column, Place string
	// Reason is a sentence for people.
	Reason string
	Span   Span
}

// placeholder is the key that stands for a parameter in a pipeline. A
// pipeline has no placeholders of its own, so Glint writes {"$glintParam": 1}
// where a value goes, and source/mongodb puts the value there, typed.
const placeholder = "$glintParam"

// FindMongo lists the conditions in a MongoDB query that a filter can change.
// zone is the connection's time zone, which says whether a $dateTrunc of now
// is the period people mean.
func FindMongo(query string, tables Tables, zone string) Result {
	r, _ := findMongo(query, tables, zone)
	return r
}

// mongoFound is what Apply needs to know of a query, beyond its targets.
type mongoFound struct {
	root *pipeline.Node
	// inExpr has the conditions inside $expr, by where they start. The others
	// are a field of a query document, from its key to the end of its value.
	inExpr map[int]bool
	// truncs are the time grains' $dateTrunc objects, by where they start.
	truncs map[int]*pipeline.Node
}

func findMongo(text string, tables Tables, zone string) (Result, *mongoFound) {
	if strings.TrimSpace(text) == "" {
		return Result{}, nil
	}
	q, err := pipeline.Read(text)
	if err != nil {
		return Result{Unreadable: "Glint couldn't read this query: " + err.Message}, nil
	}
	uses := false
	pipeline.Walk(q.Root, func(n *pipeline.Node) bool {
		for _, f := range n.Fields {
			uses = uses || f.Key == placeholder
		}
		return !uses
	})
	if uses {
		return Result{Unreadable: "This query already has " + placeholder + " in it, so Glint can't add filters to it."}, nil
	}
	f := &mongoFinder{text: text, tables: tables, zone: zone, found: &mongoFound{root: q.Root, inExpr: map[int]bool{}, truncs: map[int]*pipeline.Node{}}, keys: map[string]int{}}
	start := docState{}
	if table, ok := f.table(q.Collection); ok {
		start.table = &table
	}
	f.pipeline(q.Stages(), mongoScope{docs: start})
	return Result{Targets: inOrder(f.targets), Skipped: f.skipped}, f.found
}

type mongoFinder struct {
	text    string
	tables  Tables
	zone    string
	targets []Target
	skipped []Skipped
	found   *mongoFound
	// keys counts the sub-pipelines with each key, to tell apart two from one collection.
	keys map[string]int
}

// table is the synced collection with a name. A MongoDB connection has one
// database, so the name is enough.
func (f *mongoFinder) table(name string) (Table, bool) {
	for t := range f.tables {
		if t.Name == name {
			return t, true
		}
	}
	return Table{}, false
}

// mongoScope is one pipeline: the main one, or one inside a stage.
type mongoScope struct {
	key, place string
	docs       docState
}

// docState is what Glint knows of the documents at a stage.
type docState struct {
	// table is the collection they're from, unchanged but for changed. Nil
	// once a stage, such as $group, makes documents of its own.
	table   *Table
	changed []string
	// only are the fields a $project kept, when it named those it keeps. Nil
	// means every field.
	only []string
}

// changes says that a stage makes or changes a field.
func (d *docState) changes(path string) {
	d.changed = append(slices.Clip(d.changed), strings.TrimPrefix(path, "$"))
}

// fromCollection reports whether a field is still the collection's own.
func (d docState) fromCollection(path string) bool {
	if d.table == nil {
		return false
	}
	if d.only != nil && !slices.ContainsFunc(d.only, func(k string) bool { return path == k || strings.HasPrefix(path, k+".") }) {
		return false
	}
	for _, c := range d.changed {
		if path == c || strings.HasPrefix(path, c+".") || strings.HasPrefix(c, path+".") {
			return false
		}
	}
	return true
}

func (s mongoScope) child(key, place string) mongoScope {
	if s.place != "" {
		place = s.place + " › " + place
	}
	return mongoScope{key: s.key + key + "/", place: place}
}

// pipeline reads each stage's conditions, keeping track of what each stage
// does to the documents' fields.
func (f *mongoFinder) pipeline(stages []*pipeline.Node, s mongoScope) {
	matches, made := 0, map[string]int{}
	for i, stage := range stages {
		name, body := stage.Fields[0].Key, stage.Fields[0].Value
		if grainStages[name] {
			made[name]++
			place := fmt.Sprintf("%s of stage %d", name, i+1)
			if s.place != "" {
				place = s.place + " › " + place
			}
			f.grains(body, fmt.Sprintf("%s%s%d", s.key, strings.TrimPrefix(name, "$"), made[name]), place, s.docs)
		}
		switch name {
		case "$match":
			matches++
			place := fmt.Sprintf("$match of stage %d", i+1)
			if s.place != "" {
				place = s.place + " › " + place
			}
			f.match(body, fmt.Sprintf("%smatch%d", s.key, matches), place, s.docs)
		case "$sort", "$limit", "$skip", "$sample":
		case "$lookup", "$graphLookup":
			from := body.Get("from")
			if sub := body.Get("pipeline"); name == "$lookup" && sub != nil && sub.Kind == pipeline.Array && from != nil && from.Kind == pipeline.String {
				f.sub(sub, s, "lookup:"+from.Text, "$lookup from "+from.Text, from.Text)
			}
			if as := body.Get("as"); as != nil && as.Kind == pipeline.String {
				s.docs.changes(as.Text)
			} else {
				s.docs = docState{}
			}
		case "$unionWith":
			if coll := body.Get("coll"); coll != nil && coll.Kind == pipeline.String {
				if sub := body.Get("pipeline"); sub != nil && sub.Kind == pipeline.Array {
					f.sub(sub, s, "unionWith:"+coll.Text, "$unionWith of "+coll.Text, coll.Text)
				}
			}
			// The documents are now from two collections.
			s.docs = docState{}
		case "$facet":
			for _, branch := range body.Fields {
				if branch.Value.Kind == pipeline.Array {
					sub := s.child("facet:"+branch.Key, "$facet branch "+branch.Key)
					sub.key = f.uniqueKey(sub.key)
					sub.docs = s.docs
					f.pipeline(branch.Value.Items, sub)
				}
			}
			s.docs = docState{}
		case "$addFields", "$set":
			for _, field := range body.Fields {
				s.docs.changes(field.Key)
			}
		case "$unset":
			for _, n := range append([]*pipeline.Node{body}, body.Items...) {
				if n.Kind == pipeline.String {
					s.docs.changes(n.Text)
				}
			}
		case "$unwind":
			path := body
			if body.Kind == pipeline.Object {
				path = body.Get("path")
				if index := body.Get("includeArrayIndex"); index != nil && index.Kind == pipeline.String {
					s.docs.changes(index.Text)
				}
			}
			if path != nil && path.Kind == pipeline.String {
				s.docs.changes(path.Text)
			} else {
				s.docs = docState{}
			}
		case "$project":
			// 1 and true keep a field, and 0 and false leave it out. Anything
			// else makes it. Naming a field to keep or make leaves out the
			// rest, but for _id.
			var kept []string
			including := false
			for _, field := range body.Fields {
				v := field.Value
				switch {
				case v.Kind == pipeline.Bool && v.Text == "true", v.Kind == pipeline.Number && v.Text == "1":
					kept = append(kept, field.Key)
					including = including || field.Key != "_id"
				case v.Kind == pipeline.Bool, v.Kind == pipeline.Number && v.Text == "0":
				default:
					s.docs.changes(field.Key)
					including = true
				}
			}
			if including {
				s.docs.only = append(append([]string{"_id"}, kept...), s.docs.changed...)
			}
		case "$setWindowFields":
			for _, field := range fieldsOf(body.Get("output")) {
				s.docs.changes(field.Key)
			}
		default:
			// Such as $group and $replaceRoot: documents of the stage's own.
			s.docs = docState{}
		}
	}
}

// sub reads a pipeline inside a stage, on another collection's documents.
func (f *mongoFinder) sub(stages *pipeline.Node, s mongoScope, key, place, collection string) {
	inner := s.child(key, place)
	inner.key = f.uniqueKey(inner.key)
	if table, ok := f.table(collection); ok {
		inner.docs = docState{table: &table}
	}
	f.pipeline(stages.Items, inner)
}

// uniqueKey numbers the second pipeline with a key, and those after.
func (f *mongoFinder) uniqueKey(key string) string {
	f.keys[key]++
	if n := f.keys[key]; n > 1 {
		return strings.TrimSuffix(key, "/") + "#" + strconv.Itoa(n) + "/"
	}
	return key
}

// match reads a $match's conditions: its fields, those in a top-level $and,
// and comparisons in $expr. Those in $or, $nor, and $not aren't offered, as
// in SQL.
func (f *mongoFinder) match(doc *pipeline.Node, clause, place string, docs docState) {
	if doc.Kind != pipeline.Object {
		return
	}
	r := mongoReader{f: f, place: place, docs: docs}
	r.query(doc)
	targets := targetsOf(clause, place, r.conditions)
	for i := range targets {
		t := &targets[i]
		// Several comparisons of one field are one part of the query, which
		// changes as a whole: list it once.
		var spans []Span
		var texts []string
		for _, s := range t.Conditions {
			if !slices.Contains(spans, s) {
				spans = append(spans, s)
				texts = append(texts, f.text[s.Start:s.End])
			}
		}
		t.Conditions, t.WrittenSQL = spans, strings.Join(texts, ", ")
	}
	f.targets = append(f.targets, targets...)
}

// mongoReader reads the conditions of one $match.
type mongoReader struct {
	f          *mongoFinder
	place      string
	docs       docState
	conditions []condition
}

func (r *mongoReader) query(doc *pipeline.Node) {
	for i := range doc.Fields {
		field := &doc.Fields[i]
		switch {
		case field.Key == "$and" && field.Value.Kind == pipeline.Array:
			for _, item := range field.Value.Items {
				if item.Kind == pipeline.Object {
					r.query(item)
				}
			}
		case field.Key == "$expr":
			r.expr(field.Value)
		case strings.HasPrefix(field.Key, "$"):
			// $or, $nor, $text, $comment, and others.
		default:
			r.field(field)
		}
	}
}

// matchOps are the comparisons a query document can make, as SQL writes them.
var matchOps = map[string]string{
	"$eq": "=", "$ne": "<>", "$gt": ">", "$gte": ">=", "$lt": "<", "$lte": "<=", "$in": "in", "$nin": "not in",
}

// field reads a field of a query document, such as "status": "paid" or
// "created_at": {"$gte": …, "$lt": …}. Each comparison is a condition, and a
// field with any that Glint can't read has none.
func (r *mongoReader) field(field *pipeline.Field) {
	path, v := field.Key, field.Value
	type comparison struct {
		op       string
		operands []*pipeline.Node
	}
	var comparisons []comparison
	if isOperators(v) {
		for _, o := range v.Fields {
			op, ok := matchOps[o.Key]
			if !ok {
				return
			}
			operands := []*pipeline.Node{o.Value}
			if op == "in" || op == "not in" {
				if o.Value.Kind != pipeline.Array || len(o.Value.Items) == 0 {
					return
				}
				operands = o.Value.Items
			}
			comparisons = append(comparisons, comparison{op, operands})
		}
	} else {
		comparisons = []comparison{{"=", []*pipeline.Node{v}}}
	}
	span := Span{field.KeyStart, v.End}
	col, typ, reason := r.column(path)
	var found []condition
	for _, cmp := range comparisons {
		c := condition{span: span, column: path, name: path, key: path, op: cmp.op, written: r.f.text[span.Start:span.End], typ: typ, sure: true}
		if reason == "" {
			reason = datesAsText(path, col, cmp.op, cmp.operands)
		}
		if !readMongo(&c, col, cmp.operands, false, r.f.zone) {
			if reason != "" && looksComparable(cmp.operands) {
				r.skip(path, span, reason)
			}
			return
		}
		if reason != "" {
			r.skip(path, span, reason)
			return
		}
		if len(found) > 0 && found[0].kind != c.kind {
			return
		}
		found = append(found, c)
	}
	r.add(found, path)
}

// expr reads $expr: one comparison, or an $and of them, such as
// {"$gte": ["$created_at", {"$dateSubtract": {"startDate": "$$NOW", "unit": "day", "amount": 30}}]}.
func (r *mongoReader) expr(e *pipeline.Node) {
	if e.Operator() == "$and" {
		if args := e.Fields[0].Value; args.Kind == pipeline.Array {
			for _, item := range args.Items {
				r.expr(item)
			}
		}
		return
	}
	op, ok := exprOps[e.Operator()]
	if !ok {
		return
	}
	args := e.Fields[0].Value
	if args.Kind != pipeline.Array || len(args.Items) != 2 {
		return
	}
	left, right := args.Items[0], args.Items[1]
	path, isPath := fieldPath(left)
	if !isPath {
		var flip bool
		if path, flip = fieldPath(right); !flip || op == "in" {
			return
		}
		op, right = flipped[op], left
	}
	if _, other := fieldPath(right); other {
		return
	}
	operands := []*pipeline.Node{right}
	if op == "in" {
		if right.Kind != pipeline.Array || len(right.Items) == 0 {
			return
		}
		operands = right.Items
	}
	span := Span{e.Start, e.End}
	col, typ, reason := r.column(path)
	if reason == "" {
		reason = datesAsText(path, col, op, operands)
	}
	c := condition{span: span, column: path, name: path, key: path, op: op, written: r.f.text[span.Start:span.End], typ: typ, sure: true}
	if !readMongo(&c, col, operands, true, r.f.zone) {
		if reason != "" && looksComparable(operands) {
			r.skip(path, span, reason)
		}
		return
	}
	if reason != "" {
		r.skip(path, span, reason)
		return
	}
	r.f.found.inExpr[span.Start] = true
	r.add([]condition{c}, path)
}

var exprOps = map[string]string{"$eq": "=", "$ne": "<>", "$gt": ">", "$gte": ">=", "$lt": "<", "$lte": "<=", "$in": "in"}

func (r *mongoReader) add(conditions []condition, path string) {
	for i := range conditions {
		c := &conditions[i]
		if r.docs.fromCollection(path) && safePath(path) {
			c.source = &Source{Table: *r.docs.table, Column: path}
		}
	}
	r.conditions = append(r.conditions, conditions...)
}

func (r *mongoReader) skip(path string, span Span, reason string) {
	r.f.skipped = append(r.f.skipped, Skipped{Column: path, Place: r.place, Reason: reason, Span: span})
}

// fieldPath reads "$created_at" in an expression as the field created_at.
// "$$NOW" and other variables aren't fields.
func fieldPath(n *pipeline.Node) (string, bool) {
	if n.Kind != pipeline.String || !strings.HasPrefix(n.Text, "$") || strings.HasPrefix(n.Text, "$$") || len(n.Text) == 1 {
		return "", false
	}
	return n.Text[1:], true
}

// safePath is a field Glint can name in a pipeline of its own, to list its
// values: a path whose names have no $ in them.
var safePathPattern = regexp.MustCompile(`^[^$.]+(\.[^$.]+)*$`)

func safePath(path string) bool { return safePathPattern.MatchString(path) }

// isOperators reports whether a field's value is comparisons, such as
// {"$gte": 1}, rather than a value to equal, which can be an object or one
// of Extended JSON's, such as {"$date": …}.
func isOperators(n *pipeline.Node) bool {
	if n.Kind != pipeline.Object || len(n.Fields) == 0 || extendedJSON(n) != "" {
		return false
	}
	for _, f := range n.Fields {
		if !strings.HasPrefix(f.Key, "$") {
			return false
		}
	}
	return true
}

// extendedJSON is the key of Extended JSON's way of writing a BSON value,
// such as $date or $numberLong, or "".
func extendedJSON(n *pipeline.Node) string {
	switch op := n.Operator(); op {
	case "$date", "$numberInt", "$numberLong", "$numberDouble", "$numberDecimal", "$oid", "$binary", "$uuid",
		"$timestamp", "$regularExpression", "$symbol", "$code", "$minKey", "$maxKey", "$undefined", "$dbPointer":
		return op
	}
	return ""
}

// column is what Glint knows of a field at this stage: its kind and type
// from the synced schema while it's the collection's, and otherwise nothing,
// so the written value says. reason says why it can't have a filter.
func (r *mongoReader) column(path string) (columnKind, source.Type, string) {
	if !r.docs.fromCollection(path) {
		return unknownType, source.Unknown, ""
	}
	if path == "_id" {
		return otherType, source.Unknown, fmt.Sprintf("Glint doesn't offer a filter on %s, which holds IDs.", path)
	}
	written, ok := r.f.tables[*r.docs.table][path]
	if !ok {
		return unknownType, source.Unknown, ""
	}
	return mongoColumn(path, written)
}

// numberTypes are BSON's numbers, narrowest first, and what Glint sends a
// value for each as.
var numberTypes = []bsonNumber{{"int", source.Int64}, {"long", source.Int64}, {"double", source.Float64}, {"decimal", source.Decimal}}

type bsonNumber struct {
	name string
	typ  source.Type
}

// mongoColumn reads a field's type as the schema has it: one BSON type, or
// several with how often each was seen, such as "int 97%, string 3%".
func mongoColumn(path, written string) (columnKind, source.Type, string) {
	var types []string
	for _, part := range strings.Split(written, ", ") {
		name, _, _ := strings.Cut(strings.TrimSpace(part), " ")
		// Comparisons leave out empty values, as SQL's do.
		if name != "" && name != "null" && name != "undefined" && !slices.Contains(types, name) {
			types = append(types, name)
		}
	}
	widest := -1
	for _, t := range types {
		i := slices.IndexFunc(numberTypes, func(n bsonNumber) bool { return n.name == t })
		if i < 0 {
			widest = -2
			break
		}
		widest = max(widest, i)
	}
	switch {
	case len(types) == 0:
		return unknownType, source.Unknown, ""
	case widest >= 0:
		return numberType, numberTypes[widest].typ, ""
	case len(types) > 1:
		return otherType, source.Unknown, fmt.Sprintf("Glint doesn't offer a filter on %s, because the sampled documents hold more than one type in it: %s.", path, written)
	}
	switch types[0] {
	case "date":
		return timeType, source.Moment, ""
	case "string":
		return textType, source.Text, ""
	case "bool":
		return boolType, source.Bool, ""
	case "objectId":
		return otherType, source.Unknown, fmt.Sprintf("Glint doesn't offer a filter on %s, which holds IDs.", path)
	case "array":
		return otherType, source.Unknown, fmt.Sprintf("Glint doesn't offer a filter on %s, because it's an array, or inside one, where a condition holds when any of its values matches.", path)
	}
	return otherType, source.Unknown, ""
}

// datesAsText is why a range of text, such as "created_at": {"$gte":
// "2026-01-01"}, gets no filter, or "".
func datesAsText(path string, col columnKind, op string, operands []*pipeline.Node) string {
	if col != textType && col != unknownType || op == "=" || op == "<>" || op == "in" || op == "not in" {
		return ""
	}
	for _, o := range operands {
		if o.Kind == pipeline.String {
			if _, ok := parseTime(o.Text); ok {
				return fmt.Sprintf("Glint doesn't offer a filter on %s, because it holds dates as text, which compare correctly only when every one is written the same way.", path)
			}
		}
	}
	return ""
}

// looksComparable reports whether operands are values, so that a reason for
// not offering a filter on them is worth giving.
func looksComparable(operands []*pipeline.Node) bool {
	for _, o := range operands {
		if o.Kind == pipeline.Object && extendedJSON(o) == "" && o.Operator() != "$literal" || o.Kind == pipeline.Array {
			return false
		}
	}
	return true
}

// readMongo reads a condition's values and works out its kind, as readValues
// does for SQL. MongoDB doesn't convert between types: a string never equals
// a number or a date, so a value has to be of the field's kind.
func readMongo(c *condition, col columnKind, operands []*pipeline.Node, inExpr bool, zone string) bool {
	if col == otherType {
		return false
	}
	if (col == timeType || col == unknownType) && c.op != "<>" && c.op != "in" && c.op != "not in" {
		var values []value
		for _, o := range operands {
			v := mongoTime(o, inExpr, zone)
			if v.kind == notTime {
				values = nil
				break
			}
			values = append(values, v)
		}
		if values != nil {
			c.kind, c.values, c.typ = Date, values, source.Moment
			return true
		}
	}
	if col == timeType {
		return false
	}
	typ := c.typ
	for _, o := range operands {
		lit, ok := mongoLiteral(o, inExpr)
		if !ok || (c.kind != "" && lit.kind != c.kind) {
			return false
		}
		switch {
		case col == textType && lit.kind != Text, col == numberType && lit.kind != Number, col == boolType && lit.kind != Boolean:
			return false
		}
		c.kind = lit.kind
		c.lits = append(c.lits, lit.text)
		if col == unknownType && lit.kind == Number && (typ == source.Unknown || widerNumber(lit.typ, typ)) {
			typ = lit.typ
		}
	}
	if !kindOps[c.kind][c.op] {
		return false
	}
	switch c.kind {
	case Boolean:
		c.boolean = BoolValue{Value: (c.lits[0] == "true") == (c.op == "=")}
		typ = source.Bool
	case Text:
		typ = source.Text
	}
	c.typ = typ
	return true
}

func widerNumber(a, b source.Type) bool {
	rank := map[source.Type]int{source.Int64: 1, source.Float64: 2, source.Decimal: 3}
	return rank[a] > rank[b]
}

// mongoLit is a constant in a pipeline, and what kind of value it is.
type mongoLit struct {
	kind Kind
	text string
	// typ is a number's own type: Int64, Float64, or Decimal.
	typ source.Type
}

var wholeNumber = regexp.MustCompile(`^-?\d+$`)

// mongoLiteral reads a constant. In $expr, a string that starts with $ is a
// field or a variable, unless it's in $literal.
func mongoLiteral(n *pipeline.Node, inExpr bool) (mongoLit, bool) {
	switch n.Kind {
	case pipeline.String:
		if inExpr && strings.HasPrefix(n.Text, "$") {
			return mongoLit{}, false
		}
		return mongoLit{kind: Text, text: n.Text}, true
	case pipeline.Number:
		if wholeNumber.MatchString(n.Text) {
			if _, err := strconv.ParseInt(n.Text, 10, 64); err == nil {
				return mongoLit{kind: Number, text: n.Text, typ: source.Int64}, true
			}
		}
		return mongoLit{kind: Number, text: n.Text, typ: source.Float64}, true
	case pipeline.Bool:
		return mongoLit{kind: Boolean, text: n.Text}, true
	case pipeline.Object:
		inner := n.Get(n.Operator())
		switch op := n.Operator(); op {
		case "$literal":
			if inExpr {
				return mongoLiteral(inner, false)
			}
		case "$numberInt", "$numberLong", "$numberDouble", "$numberDecimal":
			if inner.Kind != pipeline.String || !decimal.MatchString(inner.Text) {
				return mongoLit{}, false
			}
			typ := map[string]source.Type{"$numberInt": source.Int64, "$numberLong": source.Int64, "$numberDouble": source.Float64, "$numberDecimal": source.Decimal}[op]
			return mongoLit{kind: Number, text: inner.Text, typ: typ}, true
		}
	}
	return mongoLit{}, false
}

// mongoTime reads a value as a time: a {"$date": …}, and in $expr also now,
// written "$$NOW", truncated with $dateTrunc or moved with $dateAdd and
// $dateSubtract.
func mongoTime(n *pipeline.Node, inExpr bool, zone string) value {
	if n == nil {
		return value{kind: notTime}
	}
	if n.Operator() == "$date" {
		inner := n.Get("$date")
		switch {
		case inner.Kind == pipeline.String:
			if bound, ok := parseTime(inner.Text); ok && strings.Contains(bound, "T") {
				return value{kind: absolute, bound: bound}
			}
		case inner.Operator() == "$numberLong" && inner.Get("$numberLong").Kind == pipeline.String:
			if ms, err := strconv.ParseInt(inner.Get("$numberLong").Text, 10, 64); err == nil {
				if bound, ok := parseTime(time.UnixMilli(ms).UTC().Format("2006-01-02T15:04:05.999999Z07:00")); ok {
					return value{kind: absolute, bound: bound}
				}
			}
		}
		return value{kind: notTime}
	}
	if !inExpr {
		return value{kind: notTime}
	}
	if inner := n.Get("$literal"); n.Operator() == "$literal" {
		return mongoTime(inner, false, zone)
	}
	if n.Kind == pipeline.String && n.Text == "$$NOW" {
		return value{kind: relative}
	}
	args := n.Get(n.Operator())
	switch n.Operator() {
	case "$dateTrunc":
		date := mongoTime(args.Get("date"), true, zone)
		if date.kind != relative || date.rel.trunc != "" || date.rel.offset {
			return value{kind: timeExpr}
		}
		unit, ok := mongoUnit(args.Get("unit"))
		v := value{kind: relative, rel: relTime{trunc: unit}}
		known := map[string]bool{"date": true, "unit": true, "timezone": true, "startOfWeek": true, "binSize": true}
		for _, f := range fieldsOf(args) {
			if !known[f.Key] {
				v.rel.odd = true
			}
		}
		if size := args.Get("binSize"); size != nil && !(size.Kind == pipeline.Number && size.Text == "1") {
			v.rel.odd = true
		}
		if unit == Week && !monday(args.Get("startOfWeek")) {
			v.rel.odd = true
		}
		if !ok || !sameZone(args.Get("timezone"), zone) {
			v.rel.odd = true
		}
		return v
	case "$dateAdd", "$dateSubtract":
		start := mongoTime(args.Get("startDate"), true, zone)
		if start.kind != relative || start.rel.offset {
			return value{kind: timeExpr}
		}
		unit, ok := mongoUnit(args.Get("unit"))
		amount := args.Get("amount")
		count, err := 0, error(nil)
		if amount != nil && amount.Kind == pipeline.Number {
			count, err = strconv.Atoi(amount.Text)
		} else {
			err = strconv.ErrSyntax
		}
		v := start
		v.rel.offset, v.rel.unit, v.rel.count = true, unit, count
		if n.Operator() == "$dateSubtract" {
			v.rel.count = -count
		}
		if !ok || err != nil || !sameZone(args.Get("timezone"), zone) && args.Get("timezone") != nil {
			v.rel.odd = true
		}
		return v
	case "$dateFromString", "$dateFromParts", "$toDate":
		return value{kind: timeExpr}
	}
	return value{kind: notTime}
}

// mongoUnit reads a unit of $dateTrunc, $dateAdd, or $dateSubtract. Glint
// has words for day to year.
func mongoUnit(n *pipeline.Node) (Unit, bool) {
	if n == nil || n.Kind != pipeline.String {
		return "", false
	}
	switch u := Unit(n.Text); u {
	case Day, Week, Month, Quarter, Year:
		return u, true
	}
	return "", false
}

// monday reports whether a startOfWeek is Monday. MongoDB's weeks start on
// Sunday without one.
func monday(n *pipeline.Node) bool {
	return n != nil && n.Kind == pipeline.String && (strings.EqualFold(n.Text, "monday") || strings.EqualFold(n.Text, "mon"))
}

// sameZone reports whether a $dateTrunc's timezone is the connection's: it's
// in UTC without one.
func sameZone(n *pipeline.Node, zone string) bool {
	if n == nil {
		return zone == "UTC" || zone == "Etc/UTC" || zone == ""
	}
	return n.Kind == pipeline.String && n.Text == zone
}

// fieldsOf is an object's fields, or none.
func fieldsOf(n *pipeline.Node) []pipeline.Field {
	if n == nil || n.Kind != pipeline.Object {
		return nil
	}
	return n.Fields
}
