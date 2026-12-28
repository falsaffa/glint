package filters

import (
	"strings"

	"github.com/falsaffa/glint/backend/internal/pipeline"
)

// grainStages are the stages whose $dateTrunc can be a time grain: where a
// pipeline makes the values that it groups or charts by.
var grainStages = map[string]bool{"$group": true, "$project": true, "$addFields": true, "$set": true, "$setWindowFields": true}

// mongoTrunc is one $dateTrunc of a field.
type mongoTrunc struct {
	path string
	// args is the $dateTrunc's object, which changes as a whole.
	args *pipeline.Node
	// word is its unit as written, with its week's first day, to tell units apart.
	word string
	// grain is the unit, or "" for one Glint has no word for, such as a week
	// that starts on Sunday.
	grain   Unit
	written string
	// plain is whether it stands by itself, as a field's value. Inside
	// another expression, another unit could give a chart that's wrong
	// without looking wrong.
	plain bool
	// fixed is whether its unit is a constant, it truncates by one unit, and
	// its time zone is a constant, so that only the unit changes.
	fixed bool
}

// grains finds a stage's time grains: each field's $dateTrunc, in
// $group's _id, a $project's fields, or $setWindowFields' partitionBy, at
// any depth of plain objects. All of a field's in one stage are one target.
func (f *mongoFinder) grains(body *pipeline.Node, clause, place string, docs docState) {
	var found []mongoTrunc
	var visit func(n *pipeline.Node, plain bool)
	visit = func(n *pipeline.Node, plain bool) {
		if n.Operator() == "$dateTrunc" {
			if t, ok := f.trunc(n, plain); ok {
				found = append(found, t)
			}
			plain = false
		}
		expression := n.Kind == pipeline.Object && len(n.Fields) > 0 && strings.HasPrefix(n.Fields[0].Key, "$")
		for _, field := range n.Fields {
			visit(field.Value, plain && !expression)
		}
		for _, item := range n.Items {
			visit(item, false)
		}
	}
	visit(body, true)

	var order []string
	groups := map[string][]mongoTrunc{}
	for _, t := range found {
		if len(groups[t.path]) == 0 {
			order = append(order, t.path)
		}
		groups[t.path] = append(groups[t.path], t)
	}
	for _, path := range order {
		group := groups[path]
		first := group[0]
		ok := true
		for _, t := range group {
			ok = ok && t.plain && t.fixed && t.word == first.word
		}
		if !ok {
			continue
		}
		target := Target{
			Key: clause + "/grain/" + path, Place: place, Column: path, ColumnName: path, Kind: Grain,
			WrittenGrain: first.grain, WrittenSQL: first.written, Units: grainUnits,
		}
		if docs.fromCollection(path) && safePath(path) {
			target.Source = &Source{Table: *docs.table, Column: path}
		}
		for _, t := range group {
			target.Conditions = append(target.Conditions, Span{t.args.Start, t.args.End})
			f.found.truncs[t.args.Start] = t.args
		}
		f.targets = append(f.targets, target)
	}
}

// mongoUnits are $dateTrunc's units that Glint has words for.
var mongoUnits = map[string]Unit{
	"second": Second, "minute": Minute, "hour": Hour, "day": Day, "week": Week, "month": Month, "quarter": Quarter, "year": Year,
}

// trunc reads a $dateTrunc of a field, such as
// {"$dateTrunc": {"date": "$created_at", "unit": "month"}}.
func (f *mongoFinder) trunc(n *pipeline.Node, plain bool) (mongoTrunc, bool) {
	args := n.Get("$dateTrunc")
	if args == nil || args.Kind != pipeline.Object {
		return mongoTrunc{}, false
	}
	path, ok := fieldPath(args.Get("date"))
	if !ok {
		return mongoTrunc{}, false
	}
	t := mongoTrunc{path: path, args: args, written: f.text[n.Start:n.End], plain: plain, fixed: true}
	// In an expression, a string that starts with $ is a field or a variable.
	constant := func(v *pipeline.Node) bool { return v.Kind == pipeline.String && !strings.HasPrefix(v.Text, "$") }
	optional := func(key string) bool { v := args.Get(key); return v == nil || constant(v) }
	unit := args.Get("unit")
	if unit == nil || !constant(unit) || !optional("timezone") || !optional("startOfWeek") {
		t.fixed = false
		return t, true
	}
	if size := args.Get("binSize"); size != nil && !(size.Kind == pipeline.Number && size.Text == "1") {
		t.fixed = false
	}
	for _, field := range args.Fields {
		switch field.Key {
		case "date", "unit", "timezone", "startOfWeek", "binSize":
		default:
			t.fixed = false
		}
	}
	t.word = unit.Text
	t.grain = mongoUnits[t.word]
	if t.grain == Week {
		start := args.Get("startOfWeek")
		if !monday(start) {
			t.grain = ""
		}
		if start != nil {
			t.word += "/" + strings.ToLower(start.Text)
		}
	}
	return t, true
}

// grainArgs writes a $dateTrunc's object with another unit, keeping the rest
// as written. Glint writes the unit as one of its own fixed words, and a
// week as starting on Monday, as on SQL.
func grainArgs(text string, args *pipeline.Node, unit Unit) string {
	var parts []string
	for _, field := range args.Fields {
		switch field.Key {
		case "startOfWeek":
			// Written again with the unit when it's a week. MongoDB ignores it otherwise.
		case "unit":
			parts = append(parts, `"unit": "`+string(unit)+`"`)
			if unit == Week {
				parts = append(parts, `"startOfWeek": "monday"`)
			}
		default:
			parts = append(parts, text[field.KeyStart:field.Value.End])
		}
	}
	return "{" + strings.Join(parts, ", ") + "}"
}
