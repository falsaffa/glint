package pipeline

import (
	"slices"
	"strconv"
	"strings"
)

// Step is one stage of a pipeline, as the editor shows it.
type Step struct {
	Stage string
	// Start and End are the stage's bytes in the text.
	Start, End int
	// Kind is what the stage does, in words, such as Group. Summary is what
	// it does it with, such as "by month of created_at: sum of total".
	Kind, Summary string
	// The form that can take the stage whole, if one can. At most one is set.
	Group *GroupForm
	Match *MatchForm
	Sort  *SortForm
	Limit *int64
	// After are the fields that come out of the stage.
	After StepFields
}

// StepFields are the fields of the documents at a step, when Glint can tell.
type StepFields struct {
	Known bool
	List  []StepField
}

// StepField is a field's path and its type: date, string, number, bool, another
// BSON type, or "" when Glint can't tell.
type StepField struct{ Name, Type string }

type GroupForm struct {
	Keys   []GroupKey
	Values []GroupValue
}

// GroupKey is a field to group by. Name is its key in _id, or "" when _id
// is the field itself. Unit is a date's, or "".
type GroupKey struct{ Name, Field, Unit, TimeZone string }

// GroupValue is what a group works out: count, sum, avg, min, or max of a field.
type GroupValue struct{ Name, Op, Field string }

type MatchForm struct{ Conditions []MatchCondition }

// MatchCondition compares a field: is, is_not, one_of, more_than,
// less_than, between, since, or before.
type MatchCondition struct {
	Field, Op string
	Values    []MatchValue
}

// MatchValue is a value as text, and its type: string, number, bool, or date.
type MatchValue struct{ Text, Type string }

type SortForm struct{ Keys []SortKey }

type SortKey struct {
	Field      string
	Descending bool
}

// ReadSteps reads a query's stages as steps. before are the collection's
// fields, by path, with their types as the synced schema has them, or nil
// when there's no schema.
func ReadSteps(text string, before map[string]string) ([]Step, StepFields, *Error) {
	q, err := Read(text)
	if err != nil {
		return nil, StepFields{}, err
	}
	fields := StepFields{}
	if before != nil && q.Collection != "" {
		fields.Known = true
		for name, typ := range before {
			fields.List = append(fields.List, StepField{Name: name, Type: simpleType(typ)})
		}
		slices.SortFunc(fields.List, func(a, b StepField) int {
			if a.Name == "_id" || b.Name == "_id" {
				return btoi(b.Name == "_id") - btoi(a.Name == "_id")
			}
			return strings.Compare(a.Name, b.Name)
		})
	}
	start := fields
	steps := make([]Step, 0, len(q.Stages()))
	for _, stage := range q.Stages() {
		step := readStep(stage, fields)
		steps = append(steps, step)
		fields = step.After
	}
	return steps, start, nil
}

func btoi(b bool) int {
	if b {
		return 1
	}
	return 0
}

// simpleType is a schema's type as forms take it: one type, with numbers as
// number, or "" for several.
func simpleType(written string) string {
	var types []string
	for _, part := range strings.Split(written, ", ") {
		name, _, _ := strings.Cut(strings.TrimSpace(part), " ")
		switch name {
		case "", "null", "undefined":
			continue
		case "int", "long", "double", "decimal":
			name = "number"
		}
		if !slices.Contains(types, name) {
			types = append(types, name)
		}
	}
	if len(types) != 1 {
		return ""
	}
	return types[0]
}

// stageWords are the stages' kinds, in words.
var stageWords = map[string]string{
	"$match": "Match", "$group": "Group", "$sort": "Sort", "$limit": "Limit", "$skip": "Skip",
	"$project": "Choose fields", "$addFields": "Add fields", "$set": "Add fields", "$unset": "Remove fields",
	"$unwind": "Unwind", "$lookup": "Look up", "$unionWith": "Add rows from", "$count": "Count",
	"$sample": "Sample", "$facet": "Facet", "$bucket": "Bucket", "$bucketAuto": "Bucket",
	"$replaceRoot": "Replace documents", "$replaceWith": "Replace documents", "$sortByCount": "Count by",
	"$setWindowFields": "Window", "$documents": "Documents", "$densify": "Fill in", "$fill": "Fill in",
	"$redact": "Redact", "$graphLookup": "Look up",
}

func readStep(stage *Node, before StepFields) Step {
	name, body := stage.Fields[0].Key, stage.Fields[0].Value
	step := Step{Stage: name, Start: stage.Start, End: stage.End, Kind: stageWords[name]}
	if step.Kind == "" {
		step.Kind = name
	}
	step.After = before
	switch name {
	case "$match":
		step.Summary = strings.Join(matchFields(body), ", ")
		step.Match = readMatch(body)
	case "$group":
		step.Group = readGroup(body)
		step.Summary = groupSummary(step.Group)
		step.After = groupFields(body, before)
	case "$sort":
		var keys []string
		form := &SortForm{}
		for _, f := range body.Fields {
			down := f.Value.Kind == Number && f.Value.Text == "-1"
			if !down && !(f.Value.Kind == Number && f.Value.Text == "1") {
				form = nil
			}
			key := f.Key
			if down {
				key += " descending"
			}
			keys = append(keys, key)
			if form != nil {
				form.Keys = append(form.Keys, SortKey{Field: f.Key, Descending: down})
			}
		}
		step.Summary = "by " + strings.Join(keys, ", ")
		if form != nil && len(form.Keys) > 0 {
			step.Sort = form
		}
	case "$limit", "$skip", "$sample":
		n := body
		if name == "$sample" {
			n = body.Get("size")
		}
		if n != nil && n.Kind == Number {
			step.Summary = n.Text
			if name == "$limit" {
				step.Summary = "to " + n.Text
				if limit, err := strconv.ParseInt(n.Text, 10, 64); err == nil && limit > 0 {
					step.Limit = &limit
				}
			}
		}
	case "$project", "$addFields", "$set":
		var names []string
		for _, f := range body.Fields {
			names = append(names, f.Key)
		}
		step.Summary = strings.Join(names, ", ")
		step.After = projectFields(name, body, before)
	case "$unset":
		names := stringsOf(body)
		step.Summary = strings.Join(names, ", ")
		step.After = without(before, names)
	case "$unwind":
		path := body
		if body.Kind == Object {
			path = body.Get("path")
		}
		if path != nil && path.Kind == String {
			step.Summary = strings.TrimPrefix(path.Text, "$")
		}
	case "$lookup", "$graphLookup":
		if from := body.Get("from"); from != nil && from.Kind == String {
			step.Summary = from.Text
		}
		if as := body.Get("as"); as != nil && as.Kind == String {
			step.After = with(before, StepField{Name: as.Text, Type: "array"})
		} else {
			step.After = StepFields{}
		}
	case "$unionWith":
		coll := body
		if body.Kind == Object {
			coll = body.Get("coll")
		}
		if coll != nil && coll.Kind == String {
			step.Summary = coll.Text
		}
		// Documents from another collection can have other fields.
		step.After = StepFields{}
	case "$count":
		if body.Kind == String {
			step.Summary = "as " + body.Text
			step.After = StepFields{Known: true, List: []StepField{{Name: body.Text, Type: "number"}}}
		}
	case "$sortByCount":
		step.After = StepFields{Known: true, List: []StepField{{Name: "_id"}, {Name: "count", Type: "number"}}}
	default:
		step.After = StepFields{}
	}
	return step
}

// matchFields are the fields a $match compares, and its other operators.
func matchFields(doc *Node) []string {
	var names []string
	for _, f := range doc.Fields {
		if f.Key == "$and" && f.Value.Kind == Array {
			for _, item := range f.Value.Items {
				for _, name := range matchFields(item) {
					if !slices.Contains(names, name) {
						names = append(names, name)
					}
				}
			}
			continue
		}
		if !slices.Contains(names, f.Key) {
			names = append(names, f.Key)
		}
	}
	return names
}

// readMatch reads a $match that the form can take: fields compared with
// values in the ways the form offers.
func readMatch(doc *Node) *MatchForm {
	if doc.Kind != Object {
		return nil
	}
	form := &MatchForm{}
	for _, f := range doc.Fields {
		if strings.HasPrefix(f.Key, "$") {
			return nil
		}
		c, ok := readCondition(f.Key, f.Value)
		if !ok {
			return nil
		}
		form.Conditions = append(form.Conditions, c)
	}
	return form
}

func readCondition(field string, v *Node) (MatchCondition, bool) {
	c := MatchCondition{Field: field}
	one := func(op string, n *Node) (MatchCondition, bool) {
		value, ok := matchValue(n)
		c.Op, c.Values = op, []MatchValue{value}
		return c, ok
	}
	if v.Kind != Object || !strings.HasPrefix(v.Operator(), "$") || v.Operator() == "$date" || strings.HasPrefix(v.Operator(), "$number") {
		if v.Kind == Object && len(v.Fields) > 1 {
			if gte, lte := v.Get("$gte"), v.Get("$lte"); len(v.Fields) == 2 && gte != nil && lte != nil {
				low, ok1 := matchValue(gte)
				high, ok2 := matchValue(lte)
				c.Op, c.Values = "between", []MatchValue{low, high}
				return c, ok1 && ok2 && low.Type == high.Type && low.Type != "date"
			}
			if strings.HasPrefix(v.Fields[0].Key, "$") {
				return c, false
			}
		}
		return one("is", v)
	}
	if len(v.Fields) != 1 {
		return c, false
	}
	arg := v.Fields[0].Value
	switch v.Operator() {
	case "$eq":
		return one("is", arg)
	case "$ne":
		return one("is_not", arg)
	case "$gt":
		return one("more_than", arg)
	case "$lt":
		if value, ok := matchValue(arg); ok && value.Type == "date" {
			return one("before", arg)
		}
		return one("less_than", arg)
	case "$gte":
		if value, ok := matchValue(arg); ok && value.Type == "date" {
			return one("since", arg)
		}
	case "$in":
		if arg.Kind != Array || len(arg.Items) == 0 {
			return c, false
		}
		c.Op = "one_of"
		for _, item := range arg.Items {
			value, ok := matchValue(item)
			if !ok {
				return c, false
			}
			c.Values = append(c.Values, value)
		}
		return c, true
	}
	return c, false
}

// matchValue reads a value the form can show: a string, a number, true or
// false, or a date.
func matchValue(n *Node) (MatchValue, bool) {
	switch n.Kind {
	case String:
		return MatchValue{Text: n.Text, Type: "string"}, true
	case Number:
		return MatchValue{Text: n.Text, Type: "number"}, true
	case Bool:
		return MatchValue{Text: n.Text, Type: "bool"}, true
	case Object:
		inner := n.Get(n.Operator())
		switch n.Operator() {
		case "$date":
			if inner.Kind == String {
				return MatchValue{Text: inner.Text, Type: "date"}, true
			}
		case "$numberInt", "$numberLong", "$numberDouble", "$numberDecimal":
			if inner.Kind == String {
				return MatchValue{Text: inner.Text, Type: "number"}, true
			}
		}
	}
	return MatchValue{}, false
}

// groupOps are what the form works out, by accumulator.
var groupOps = map[string]string{"$sum": "sum", "$avg": "avg", "$min": "min", "$max": "max"}

// readGroup reads a $group that the form can take: fields, or a date's
// unit, as _id, and counts, sums, averages, and extremes of fields.
func readGroup(body *Node) *GroupForm {
	form := &GroupForm{}
	for _, f := range body.Fields {
		if f.Key == "_id" {
			keys, ok := groupKeys(f.Value)
			if !ok {
				return nil
			}
			form.Keys = keys
			continue
		}
		acc := f.Value
		if acc.Kind != Object || len(acc.Fields) != 1 {
			return nil
		}
		op, arg := acc.Fields[0].Key, acc.Fields[0].Value
		switch {
		case op == "$sum" && arg.Kind == Number && arg.Text == "1", op == "$count" && arg.Kind == Object && len(arg.Fields) == 0:
			form.Values = append(form.Values, GroupValue{Name: f.Key, Op: "count"})
		case groupOps[op] != "" && arg.Kind == String && isPath(arg.Text):
			form.Values = append(form.Values, GroupValue{Name: f.Key, Op: groupOps[op], Field: arg.Text[1:]})
		default:
			return nil
		}
	}
	return form
}

func isPath(s string) bool {
	return strings.HasPrefix(s, "$") && !strings.HasPrefix(s, "$$") && len(s) > 1
}

func groupKeys(id *Node) ([]GroupKey, bool) {
	switch {
	case id.Kind == Null:
		return nil, true
	case id.Kind == String && isPath(id.Text):
		return []GroupKey{{Field: id.Text[1:]}}, true
	case id.Kind == Object && id.Operator() == "$dateTrunc":
		key, ok := dateKey("", id)
		return []GroupKey{key}, ok
	case id.Kind == Object && !strings.HasPrefix(id.Operator(), "$"):
		var keys []GroupKey
		for _, f := range id.Fields {
			switch v := f.Value; {
			case v.Kind == String && isPath(v.Text):
				keys = append(keys, GroupKey{Name: f.Key, Field: v.Text[1:]})
			case v.Operator() == "$dateTrunc":
				key, ok := dateKey(f.Key, v)
				if !ok {
					return nil, false
				}
				keys = append(keys, key)
			default:
				return nil, false
			}
		}
		return keys, true
	}
	return nil, false
}

// dateKey reads {"$dateTrunc": {"date": "$created_at", "unit": "month"}},
// with a time zone and a week's first day, as the form writes them.
func dateKey(name string, n *Node) (GroupKey, bool) {
	args := n.Get("$dateTrunc")
	key := GroupKey{Name: name}
	date, unit := args.Get("date"), args.Get("unit")
	if date == nil || date.Kind != String || !isPath(date.Text) || unit == nil || unit.Kind != String {
		return key, false
	}
	key.Field, key.Unit = date.Text[1:], unit.Text
	for _, f := range args.Fields {
		switch f.Key {
		case "date", "unit":
		case "timezone":
			if f.Value.Kind != String || strings.HasPrefix(f.Value.Text, "$") {
				return key, false
			}
			key.TimeZone = f.Value.Text
		case "startOfWeek":
			if unit.Text != "week" || f.Value.Kind != String || strings.ToLower(f.Value.Text) != "monday" {
				return key, false
			}
		default:
			return key, false
		}
	}
	// The form's weeks start on Monday, and MongoDB's on Sunday without it.
	if unit.Text == "week" && args.Get("startOfWeek") == nil {
		return key, false
	}
	switch unit.Text {
	case "second", "minute", "hour", "day", "week", "month", "quarter", "year":
		return key, true
	}
	return key, false
}

var opWords = map[string]string{"count": "count", "sum": "sum of ", "avg": "average of ", "min": "smallest ", "max": "largest "}

func groupSummary(form *GroupForm) string {
	if form == nil {
		return ""
	}
	var keys, values []string
	for _, k := range form.Keys {
		if k.Unit != "" {
			keys = append(keys, k.Unit+" of "+k.Field)
		} else {
			keys = append(keys, k.Field)
		}
	}
	for _, v := range form.Values {
		values = append(values, opWords[v.Op]+v.Field)
	}
	by := "all together"
	if len(keys) > 0 {
		by = "by " + strings.Join(keys, " and ")
	}
	if len(values) == 0 {
		return by
	}
	return by + ": " + strings.Join(values, ", ")
}

// groupFields are what comes out of a $group: _id, or each of its fields,
// and each value it works out.
func groupFields(body *Node, before StepFields) StepFields {
	out := StepFields{Known: true}
	typeOf := func(n *Node) string {
		if n.Kind == String && isPath(n.Text) {
			return before.typeOf(n.Text[1:])
		}
		if n.Operator() == "$dateTrunc" {
			return "date"
		}
		return ""
	}
	for _, f := range body.Fields {
		if f.Key == "_id" {
			switch {
			case f.Value.Kind == Null:
			case f.Value.Kind == Object && !strings.HasPrefix(f.Value.Operator(), "$"):
				for _, k := range f.Value.Fields {
					out.List = append(out.List, StepField{Name: "_id." + k.Key, Type: typeOf(k.Value)})
				}
			default:
				out.List = append(out.List, StepField{Name: "_id", Type: typeOf(f.Value)})
			}
			continue
		}
		typ := ""
		if acc := f.Value; acc.Kind == Object && len(acc.Fields) == 1 {
			switch op, arg := acc.Fields[0].Key, acc.Fields[0].Value; op {
			case "$sum", "$avg", "$count", "$stdDevPop", "$stdDevSamp":
				typ = "number"
			case "$min", "$max", "$first", "$last":
				typ = typeOf(arg)
			case "$push", "$addToSet":
				typ = "array"
			}
		}
		out.List = append(out.List, StepField{Name: f.Key, Type: typ})
	}
	return out
}

// projectFields are what comes out of $project, $addFields, and $set.
func projectFields(stage string, body *Node, before StepFields) StepFields {
	if stage != "$project" {
		out := before
		for _, f := range body.Fields {
			out = with(out, StepField{Name: f.Key})
		}
		return out
	}
	including, excluded := false, []string{}
	for _, f := range body.Fields {
		v := f.Value
		switch {
		case v.Kind == Bool && v.Text == "false", v.Kind == Number && v.Text == "0":
			excluded = append(excluded, f.Key)
		default:
			including = including || f.Key != "_id"
		}
	}
	if !including {
		return without(before, excluded)
	}
	out := StepFields{Known: before.Known}
	if !slices.Contains(excluded, "_id") {
		out.List = append(out.List, StepField{Name: "_id", Type: before.typeOf("_id")})
	}
	for _, f := range body.Fields {
		v := f.Value
		switch {
		case f.Key == "_id":
		case v.Kind == Bool && v.Text == "true", v.Kind == Number && v.Text == "1":
			for _, field := range before.List {
				if field.Name == f.Key || strings.HasPrefix(field.Name, f.Key+".") {
					out.List = append(out.List, field)
				}
			}
		default:
			out.List = append(out.List, StepField{Name: f.Key, Type: typeOf(v, before)})
		}
	}
	// Made fields are known even when the collection's aren't.
	out.Known = true
	return out
}

func typeOf(n *Node, before StepFields) string {
	if n.Kind == String && isPath(n.Text) {
		return before.typeOf(n.Text[1:])
	}
	return ""
}

func (f StepFields) typeOf(name string) string {
	for _, field := range f.List {
		if field.Name == name {
			return field.Type
		}
	}
	return ""
}

// with is f with a field made or changed, and nothing under it.
func with(f StepFields, field StepField) StepFields {
	out := without(f, []string{field.Name})
	out.List = append(out.List, field)
	return out
}

func without(f StepFields, names []string) StepFields {
	out := StepFields{Known: f.Known}
	for _, field := range f.List {
		if !slices.ContainsFunc(names, func(n string) bool { return field.Name == n || strings.HasPrefix(field.Name, n+".") }) {
			out.List = append(out.List, field)
		}
	}
	return out
}

func stringsOf(n *Node) []string {
	var out []string
	for _, item := range append([]*Node{n}, n.Items...) {
		if item.Kind == String {
			out = append(out, item.Text)
		}
	}
	return out
}

// Cut is a query with only its first n stages. The rest of the text stays
// as written.
func Cut(text string, n int) (string, *Error) {
	q, err := Read(text)
	if err != nil {
		return "", err
	}
	stages := q.Stages()
	if n < 1 || n > len(stages) {
		return "", &Error{Message: "The query has " + strconv.Itoa(len(stages)) + " steps, so it can't stop after step " + strconv.Itoa(n) + ".", Offset: -1}
	}
	parts := make([]string, n)
	for i, stage := range stages[:n] {
		parts[i] = text[stage.Start:stage.End]
	}
	return text[:q.Pipeline.Start] + "[" + strings.Join(parts, ", ") + "]" + text[q.Pipeline.End:], nil
}
