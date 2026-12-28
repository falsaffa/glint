package pipeline

import (
	"fmt"
	"reflect"
	"strings"
	"testing"
)

var ordersSchema = map[string]string{
	"_id": "objectId 100%", "created_at": "date 100%", "total": "double 90%, int 10%",
	"status": "string 98%, null 2%", "customer.region": "string 100%", "items": "array 100%",
}

func names(f StepFields) string {
	if !f.Known {
		return "unknown"
	}
	var out []string
	for _, field := range f.List {
		out = append(out, field.Name+":"+field.Type)
	}
	return strings.Join(out, " ")
}

func TestStepsSayWhatEachStageDoes(t *testing.T) {
	text := `{"collection": "orders", "pipeline": [
		{"$match": {"status": "paid", "total": {"$gt": 10}}},
		{"$group": {"_id": {"$dateTrunc": {"date": "$created_at", "unit": "month"}}, "revenue": {"$sum": "$total"}, "orders": {"$sum": 1}}},
		{"$sort": {"_id": 1, "revenue": -1}},
		{"$limit": 12},
		{"$project": {"month": "$_id", "revenue": 1}},
		{"$unwind": "$items"},
		{"$lookup": {"from": "customers", "localField": "c", "foreignField": "_id", "as": "customer"}},
		{"$unionWith": "refunds"},
		{"$count": "n"},
		{"$bucketAuto": {"groupBy": "$n", "buckets": 4}}
	]}`
	steps, before, err := ReadSteps(text, ordersSchema)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{
		"$match Match: status, total",
		"$group Group: by month of created_at: sum of total, count",
		"$sort Sort: by _id, revenue descending",
		"$limit Limit: to 12",
		"$project Choose fields: month, revenue",
		"$unwind Unwind: items",
		"$lookup Look up: customers",
		"$unionWith Add rows from: refunds",
		"$count Count: as n",
		"$bucketAuto Bucket: ",
	}
	for i, step := range steps {
		if got := fmt.Sprintf("%s %s: %s", step.Stage, step.Kind, step.Summary); i >= len(want) || got != want[i] {
			t.Errorf("step %d is %q", i+1, got)
		}
		if !strings.HasPrefix(text[step.Start:step.End], `{"`+step.Stage) {
			t.Errorf("step %d's text is %q", i+1, text[step.Start:step.End])
		}
	}
	if len(steps) != len(want) {
		t.Fatalf("%d steps", len(steps))
	}
	if got := names(before); got != "_id:objectId created_at:date customer.region:string items:array status:string total:number" {
		t.Errorf("before: %s", got)
	}
	for i, want := range []string{
		"_id:objectId created_at:date customer.region:string items:array status:string total:number",
		"_id:date revenue:number orders:number",
		"_id:date revenue:number orders:number",
		"_id:date revenue:number orders:number",
		"_id:date month:date revenue:number",
		"_id:date month:date revenue:number",
		"_id:date month:date revenue:number customer:array",
		"unknown",
		"n:number",
		"unknown",
	} {
		if got := names(steps[i].After); got != want {
			t.Errorf("after step %d: %s, not %s", i+1, got, want)
		}
	}
}

func TestStepsWithoutASchemaKnowOnlyWhatTheyMake(t *testing.T) {
	steps, before, err := ReadSteps(`{"collection": "orders", "pipeline": [{"$match": {}}, {"$group": {"_id": "$status", "n": {"$count": {}}}}]}`, nil)
	if err != nil {
		t.Fatal(err)
	}
	if before.Known || steps[0].After.Known {
		t.Errorf("knows %s before, and %s after the match", names(before), names(steps[0].After))
	}
	if got := names(steps[1].After); got != "_id: n:number" {
		t.Errorf("after the group: %s", got)
	}
}

func TestFormsTakeOnlyWhatTheyCanWriteBack(t *testing.T) {
	read := func(stage string) Step {
		t.Helper()
		steps, _, err := ReadSteps(`{"collection": "orders", "pipeline": [`+stage+`]}`, ordersSchema)
		if err != nil {
			t.Fatal(err)
		}
		return steps[0]
	}
	group := read(`{"$group": {"_id": {"month": {"$dateTrunc": {"date": "$created_at", "unit": "month", "timezone": "Europe/Paris"}}, "status": "$status"}, "most": {"$max": "$total"}}}`)
	if want := (&GroupForm{
		Keys:   []GroupKey{{Name: "month", Field: "created_at", Unit: "month", TimeZone: "Europe/Paris"}, {Name: "status", Field: "status"}},
		Values: []GroupValue{{Name: "most", Op: "max", Field: "total"}},
	}); !reflect.DeepEqual(group.Group, want) {
		t.Errorf("group: %+v", group.Group)
	}
	if got := names(group.After); got != "_id.month:date _id.status:string most:number" {
		t.Errorf("after the group: %s", got)
	}
	match := read(`{"$match": {"status": {"$in": ["paid", "sent"]}, "total": {"$gte": 10, "$lte": 20}, "created_at": {"$gte": {"$date": "2026-01-01T00:00:00Z"}}, "gift": true}}`)
	if want := (&MatchForm{Conditions: []MatchCondition{
		{Field: "status", Op: "one_of", Values: []MatchValue{{"paid", "string"}, {"sent", "string"}}},
		{Field: "total", Op: "between", Values: []MatchValue{{"10", "number"}, {"20", "number"}}},
		{Field: "created_at", Op: "since", Values: []MatchValue{{"2026-01-01T00:00:00Z", "date"}}},
		{Field: "gift", Op: "is", Values: []MatchValue{{"true", "bool"}}},
	}}); !reflect.DeepEqual(match.Match, want) {
		t.Errorf("match: %+v", match.Match)
	}
	if sort := read(`{"$sort": {"total": -1}}`); !reflect.DeepEqual(sort.Sort, &SortForm{Keys: []SortKey{{Field: "total", Descending: true}}}) {
		t.Errorf("sort: %+v", sort.Sort)
	}
	if limit := read(`{"$limit": 5}`); limit.Limit == nil || *limit.Limit != 5 {
		t.Errorf("limit: %v", limit.Limit)
	}
	for _, stage := range []string{
		`{"$group": {"_id": {"$year": "$created_at"}, "n": {"$sum": 1}}}`,
		`{"$group": {"_id": "$status", "n": {"$sum": {"$multiply": ["$total", 2]}}}}`,
		`{"$group": {"_id": {"$dateTrunc": {"date": "$created_at", "unit": "week"}}}}`,
		`{"$group": {"_id": {"$dateTrunc": {"date": "$created_at", "unit": "month", "binSize": 2}}}}`,
		`{"$group": {"_id": "$status", "n": {"$sum": 1}, "list": {"$push": "$total"}}}`,
		`{"$match": {"$or": [{"status": "paid"}, {"gift": true}]}}`,
		`{"$match": {"status": {"$regex": "^p"}}}`,
		`{"$match": {"total": {"$gt": 1, "$lt": 5}}}`,
		`{"$match": {"customer": {"region": "EU"}}}`,
		`{"$sort": {"score": {"$meta": "textScore"}}}`,
		`{"$limit": 0}`,
	} {
		step := read(stage)
		if step.Group != nil || step.Match != nil || step.Sort != nil || step.Limit != nil {
			t.Errorf("a form takes %s", stage)
		}
	}
}

func TestCutKeepsTheFirstStages(t *testing.T) {
	text := `{"collection": "orders",
  "pipeline": [{"$match": {"a": 1}},  {"$limit": 2}, {"$count": "n"}]}`
	got, err := Cut(text, 2)
	if err != nil {
		t.Fatal(err)
	}
	if want := `{"collection": "orders",
  "pipeline": [{"$match": {"a": 1}}, {"$limit": 2}]}`; got != want {
		t.Errorf("got %s", got)
	}
	for _, n := range []int{0, 4} {
		if _, err := Cut(text, n); err == nil || !strings.Contains(err.Message, "has 3 steps") {
			t.Errorf("stopping after step %d: %v", n, err)
		}
	}
}

// The website's steps.test.ts writes these same stages from its forms.
func TestFormsReadBackWhatTheWebsiteWrites(t *testing.T) {
	read := func(stage string) Step {
		t.Helper()
		steps, _, err := ReadSteps(`{"collection": "orders", "pipeline": [`+stage+`]}`, ordersSchema)
		if err != nil {
			t.Fatal(err)
		}
		return steps[0]
	}
	for stage, want := range map[string]*GroupForm{
		`{"$group": {"_id": {"id": "$customer.id", "month": {"$dateTrunc": {"date": "$created_at", "unit": "month", "timezone": "Europe/Paris"}}}, "total": {"$sum": "$total"}, "orders": {"$sum": 1}}}`: {
			Keys:   []GroupKey{{Name: "id", Field: "customer.id"}, {Name: "month", Field: "created_at", Unit: "month", TimeZone: "Europe/Paris"}},
			Values: []GroupValue{{Name: "total", Op: "sum", Field: "total"}, {Name: "orders", Op: "count"}},
		},
		`{"$group": {"_id": "$_id.month", "total": {"$avg": "$total"}}}`: {
			Keys: []GroupKey{{Field: "_id.month"}}, Values: []GroupValue{{Name: "total", Op: "avg", Field: "total"}},
		},
		`{"$group": {"_id": null, "most": {"$max": "$total"}}}`: {
			Values: []GroupValue{{Name: "most", Op: "max", Field: "total"}},
		},
		`{"$group": {"_id": {"$dateTrunc": {"date": "$at", "unit": "week", "timezone": "Asia/Tokyo", "startOfWeek": "monday"}}}}`: {
			Keys: []GroupKey{{Field: "at", Unit: "week", TimeZone: "Asia/Tokyo"}},
		},
	} {
		if got := read(stage).Group; !reflect.DeepEqual(got, want) {
			t.Errorf("%s: %+v", stage, got)
		}
	}
	match := read(`{"$match": {"status": {"$in": ["paid", "sent"]}, "total": {"$gte": 10, "$lte": 20.5}, "created_at": {"$gte": {"$date": "2026-01-01T00:00:00Z"}}, "gift": true, "region": {"$ne": "North"}}}`)
	if want := (&MatchForm{Conditions: []MatchCondition{
		{Field: "status", Op: "one_of", Values: []MatchValue{{"paid", "string"}, {"sent", "string"}}},
		{Field: "total", Op: "between", Values: []MatchValue{{"10", "number"}, {"20.5", "number"}}},
		{Field: "created_at", Op: "since", Values: []MatchValue{{"2026-01-01T00:00:00Z", "date"}}},
		{Field: "gift", Op: "is", Values: []MatchValue{{"true", "bool"}}},
		{Field: "region", Op: "is_not", Values: []MatchValue{{"North", "string"}}},
	}}); !reflect.DeepEqual(match.Match, want) {
		t.Errorf("match: %+v", match.Match)
	}
	if sort := read(`{"$sort": {"_id.month": 1, "total": -1}}`); !reflect.DeepEqual(sort.Sort, &SortForm{Keys: []SortKey{{Field: "_id.month"}, {Field: "total", Descending: true}}}) {
		t.Errorf("sort: %+v", sort.Sort)
	}
	if limit := read(`{"$limit": 10}`); limit.Limit == nil || *limit.Limit != 10 {
		t.Errorf("limit: %v", limit.Limit)
	}
	// A value with quotes and braces in it stays one value.
	odd := read(`{"$match": {"name": "\"}, {\"$where\": \"1\"} $x {"}}`)
	if odd.Match == nil || odd.Match.Conditions[0].Values[0].Text != `"}, {"$where": "1"} $x {` {
		t.Errorf("odd: %+v", odd.Match)
	}
}
