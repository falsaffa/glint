package filters

import (
	"fmt"
	"strings"
	"testing"

	"github.com/falsaffa/glint/backend/internal/pipeline"
)

// webShop is a MongoDB database's collections, with types as sampling names them.
var webShop = Tables{
	{"shop", "orders"}: {
		"_id": "objectId", "created_at": "date", "status": "string", "total": "double", "quantity": "int",
		"amount": "decimal", "is_test": "bool", "region": "string 80%, null 20%", "placed": "date 90%, string 10%",
		"tags": "array", "items.sku": "array", "ordered_on": "string", "customer.region": "string",
		"customer_id": "objectId", "count": "int 60%, long 30%, double 10%",
	},
	{"shop", "refunds"}: {"created_at": "date", "reason": "string"},
}

// mongo writes a query on orders with these stages.
func mongo(stages ...string) string {
	return `{"collection": "orders", "pipeline": [` + strings.Join(stages, ", ") + `]}`
}

const (
	jan = `{"$date": "2026-01-01T00:00:00Z"}`
	feb = `{"$date": "2026-02-01T00:00:00Z"}`
)

// describeMongo writes a target as place | column | kind | written | as written.
func describeMongo(t Target) string {
	written := "?"
	switch {
	case t.Written != nil:
		written = describeRange(t.Written)
	case t.WrittenText != nil:
		written = fmt.Sprint(t.WrittenText.Values)
		if t.WrittenText.Negated {
			written = "not " + written
		}
	case t.WrittenNumber != nil:
		written = describeNumbers(t.WrittenNumber)
	case t.WrittenBool != nil:
		written = fmt.Sprint(t.WrittenBool.Value)
	}
	return strings.Join([]string{t.Place, t.Column, string(t.Kind), written, t.WrittenSQL}, " | ")
}

func describeNumbers(r *NumberRange) string {
	from, to := "(…", "…)"
	if r.From != nil {
		from = map[bool]string{true: "[", false: "("}[r.From.Inclusive] + r.From.Value
	}
	if r.To != nil {
		to = r.To.Value + map[bool]string{true: "]", false: ")"}[r.To.Inclusive]
	}
	return from + ", " + to
}

func TestFindingMongoDBConditions(t *testing.T) {
	tests := []struct {
		name  string
		query string
		zone  string
		want  []string
	}{
		{
			name:  "between two dates",
			query: mongo(`{"$match": {"created_at": {"$gte": ` + jan + `, "$lt": ` + feb + `}}}`),
			want:  []string{`$match of stage 1 | created_at | date | [2026-01-01T00:00:00Z, 2026-02-01T00:00:00Z) | "created_at": {"$gte": ` + jan + `, "$lt": ` + feb + `}`},
		},
		{
			name:  "text, numbers, and true or false",
			query: mongo(`{"$match": {"status": "paid", "total": {"$gt": 100}, "is_test": false, "amount": {"$lte": {"$numberDecimal": "9.99"}}}}`),
			want: []string{
				`$match of stage 1 | status | text | [paid] | "status": "paid"`,
				`$match of stage 1 | total | number | (100, …) | "total": {"$gt": 100}`,
				`$match of stage 1 | is_test | boolean | false | "is_test": false`,
				`$match of stage 1 | amount | number | (…, 9.99] | "amount": {"$lte": {"$numberDecimal": "9.99"}}`,
			},
		},
		{
			name:  "lists, and leaving values out",
			query: mongo(`{"$match": {"status": {"$in": ["paid", "sent"]}, "region": {"$nin": ["north"]}, "customer.region": {"$ne": "west"}}}`),
			want: []string{
				`$match of stage 1 | status | text | [paid sent] | "status": {"$in": ["paid", "sent"]}`,
				`$match of stage 1 | region | text | not [north] | "region": {"$nin": ["north"]}`,
				`$match of stage 1 | customer.region | text | not [west] | "customer.region": {"$ne": "west"}`,
			},
		},
		{
			name:  "in a top-level $and",
			query: mongo(`{"$match": {"$and": [{"created_at": {"$gte": ` + jan + `}}, {"created_at": {"$lt": ` + feb + `}}]}}`),
			want:  []string{`$match of stage 1 | created_at | date | [2026-01-01T00:00:00Z, 2026-02-01T00:00:00Z) | "created_at": {"$gte": ` + jan + `}, "created_at": {"$lt": ` + feb + `}`},
		},
		{
			name:  "not in $or",
			query: mongo(`{"$match": {"$or": [{"status": "paid"}, {"total": {"$gt": 5}}]}}`),
		},
		{
			name:  "not with an operator Glint doesn't read",
			query: mongo(`{"$match": {"total": {"$gt": 5, "$exists": true}, "status": {"$regex": "^p"}}}`),
		},
		{
			name:  "the last 30 days, in $expr",
			query: mongo(`{"$match": {"$expr": {"$gte": ["$created_at", {"$dateSubtract": {"startDate": "$$NOW", "unit": "day", "amount": 30}}]}}}`),
			want:  []string{`$match of stage 1 | created_at | date | last 30 day | {"$gte": ["$created_at", {"$dateSubtract": {"startDate": "$$NOW", "unit": "day", "amount": 30}}]}`},
		},
		{
			name:  "this month, in UTC",
			query: mongo(`{"$match": {"$expr": {"$gte": ["$created_at", {"$dateTrunc": {"date": "$$NOW", "unit": "month"}}]}}}`),
			zone:  "UTC",
			want:  []string{`$match of stage 1 | created_at | date | this month | {"$gte": ["$created_at", {"$dateTrunc": {"date": "$$NOW", "unit": "month"}}]}`},
		},
		{
			name:  "a month in UTC isn't New York's",
			query: mongo(`{"$match": {"$expr": {"$gte": ["$created_at", {"$dateTrunc": {"date": "$$NOW", "unit": "month"}}]}}}`),
			zone:  "America/New_York",
			want:  []string{`$match of stage 1 | created_at | date | ? | {"$gte": ["$created_at", {"$dateTrunc": {"date": "$$NOW", "unit": "month"}}]}`},
		},
		{
			name:  "a month in the connection's time zone",
			query: mongo(`{"$match": {"$expr": {"$gte": ["$created_at", {"$dateTrunc": {"date": "$$NOW", "unit": "month", "timezone": "America/New_York"}}]}}}`),
			zone:  "America/New_York",
			want:  []string{`$match of stage 1 | created_at | date | this month | {"$gte": ["$created_at", {"$dateTrunc": {"date": "$$NOW", "unit": "month", "timezone": "America/New_York"}}]}`},
		},
		{
			name: "the previous month",
			query: mongo(`{"$match": {"$expr": {"$and": [` +
				`{"$gte": ["$created_at", {"$dateSubtract": {"startDate": {"$dateTrunc": {"date": "$$NOW", "unit": "month"}}, "unit": "month", "amount": 1}}]}, ` +
				`{"$lt": ["$created_at", {"$dateTrunc": {"date": "$$NOW", "unit": "month"}}]}]}}}`),
			want: []string{`$match of stage 1 | created_at | date | previous month | ` +
				`{"$gte": ["$created_at", {"$dateSubtract": {"startDate": {"$dateTrunc": {"date": "$$NOW", "unit": "month"}}, "unit": "month", "amount": 1}}]}, ` +
				`{"$lt": ["$created_at", {"$dateTrunc": {"date": "$$NOW", "unit": "month"}}]}`},
		},
		{
			name: "a week is this week only when it starts on Monday",
			query: mongo(`{"$match": {"$expr": {"$and": [{"$gte": ["$created_at", {"$dateTrunc": {"date": "$$NOW", "unit": "week"}}]}]}}}`,
				`{"$match": {"$expr": {"$gte": ["$created_at", {"$dateTrunc": {"date": "$$NOW", "unit": "week", "startOfWeek": "monday"}}]}}}`),
			want: []string{
				`$match of stage 1 | created_at | date | ? | {"$gte": ["$created_at", {"$dateTrunc": {"date": "$$NOW", "unit": "week"}}]}`,
				`$match of stage 2 | created_at | date | this week | {"$gte": ["$created_at", {"$dateTrunc": {"date": "$$NOW", "unit": "week", "startOfWeek": "monday"}}]}`,
			},
		},
		{
			name:  "the field on the right",
			query: mongo(`{"$match": {"$expr": {"$lt": [` + jan + `, "$created_at"]}}}`),
			want:  []string{`$match of stage 1 | created_at | date | (2026-01-01T00:00:00Z, …) | {"$lt": [` + jan + `, "$created_at"]}`},
		},
		{
			name:  "text in $expr is a field unless it's in $literal",
			query: mongo(`{"$match": {"$expr": {"$and": [{"$eq": ["$status", "$region"]}, {"$eq": ["$status", {"$literal": "$paid"}]}]}}}`),
			want:  []string{`$match of stage 1 | status | text | [$paid] | {"$eq": ["$status", {"$literal": "$paid"}]}`},
		},
		{
			name:  "after a $group, as SQL's HAVING",
			query: mongo(`{"$group": {"_id": "$status", "total": {"$sum": "$total"}}}`, `{"$match": {"total": {"$gt": 100}, "_id": "paid"}}`),
			want: []string{
				`$match of stage 2 | total | number | (100, …) | "total": {"$gt": 100}`,
				`$match of stage 2 | _id | text | [paid] | "_id": "paid"`,
			},
		},
		{
			name: "in $lookup, $unionWith, and $facet pipelines",
			query: mongo(
				`{"$lookup": {"from": "refunds", "as": "refunds", "pipeline": [{"$match": {"reason": "late"}}]}}`,
				`{"$unionWith": {"coll": "refunds", "pipeline": [{"$sort": {"_id": 1}}, {"$match": {"created_at": {"$gte": `+jan+`}}}]}}`,
				`{"$facet": {"byRegion": [{"$match": {"region": "north"}}]}}`,
			),
			want: []string{
				`$lookup from refunds › $match of stage 1 | reason | text | [late] | "reason": "late"`,
				`$unionWith of refunds › $match of stage 2 | created_at | date | [2026-01-01T00:00:00Z, …) | "created_at": {"$gte": ` + jan + `}`,
				`$facet branch byRegion › $match of stage 1 | region | text | [north] | "region": "north"`,
			},
		},
		{
			name:  "a $date in milliseconds",
			query: mongo(`{"$match": {"created_at": {"$gte": {"$date": {"$numberLong": "1767225600000"}}}}}`),
			want:  []string{`$match of stage 1 | created_at | date | [2026-01-01T00:00:00Z, …) | "created_at": {"$gte": {"$date": {"$numberLong": "1767225600000"}}}`},
		},
		{
			name:  "not text compared with a date, which MongoDB never matches",
			query: mongo(`{"$match": {"created_at": {"$gte": "2026-01-01"}, "total": "100", "is_test": "false"}}`),
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			found := FindMongo(tt.query, webShop, tt.zone)
			if found.Unreadable != "" {
				t.Fatal(found.Unreadable)
			}
			var got []string
			for _, target := range found.Targets {
				got = append(got, describeMongo(target))
			}
			if strings.Join(got, "\n") != strings.Join(tt.want, "\n") {
				t.Errorf("got\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(tt.want, "\n"))
			}
			for _, target := range found.Targets {
				for _, c := range target.Conditions {
					if tt.query[c.Start] != '"' && tt.query[c.Start] != '{' {
						t.Errorf("%s: a condition starts at %q", target.Column, tt.query[c.Start:])
					}
				}
			}
		})
	}
}

func TestMongoDBTargetsSayWhereTheirValuesCanBeListed(t *testing.T) {
	found := FindMongo(mongo(
		`{"$match": {"status": "paid"}}`,
		`{"$addFields": {"region": {"$toLower": "$region"}}}`,
		`{"$match": {"region": "north", "customer.region": "west"}}`,
		`{"$group": {"_id": "$status"}}`,
		`{"$match": {"_id": "paid"}}`,
	), webShop, "UTC")
	var got []string
	for _, target := range found.Targets {
		src := "written values"
		if target.Source != nil {
			src = target.Source.Table.Name + "." + target.Source.Column
		}
		got = append(got, target.Column+" from "+src)
	}
	want := "status from orders.status, region from written values, customer.region from orders.customer.region, _id from written values"
	if strings.Join(got, ", ") != want {
		t.Errorf("got %s, want %s", strings.Join(got, ", "), want)
	}
}

func TestMongoDBKeysStayWhenStagesAreAdded(t *testing.T) {
	before := FindMongo(mongo(`{"$match": {"status": "paid"}}`), webShop, "UTC").Targets
	after := FindMongo(mongo(`{"$sort": {"created_at": -1}}`, `{"$match": {"status": {"$in": ["paid", "sent"]}}}`), webShop, "UTC").Targets
	if len(before) != 1 || len(after) != 1 || before[0].Key != after[0].Key {
		t.Fatalf("got %v and %v", before, after)
	}
	twice := FindMongo(mongo(
		`{"$lookup": {"from": "refunds", "as": "a", "pipeline": [{"$match": {"reason": "late"}}]}}`,
		`{"$lookup": {"from": "refunds", "as": "b", "pipeline": [{"$match": {"reason": "late"}}]}}`,
	), webShop, "UTC").Targets
	if len(twice) != 2 || twice[0].Key == twice[1].Key {
		t.Errorf("got %v", twice)
	}
}

func TestMongoDBFieldsGlintWontFilterSayWhy(t *testing.T) {
	found := FindMongo(mongo(`{"$match": {`+
		`"placed": {"$gte": `+jan+`}, "tags": "vip", "items.sku": {"$in": ["a"]}, "customer_id": {"$oid": "6757a1f0c2b1d9e8a7f60001"}, `+
		`"_id": {"$oid": "6757a1f0c2b1d9e8a7f60001"}, "ordered_on": {"$gte": "2026-01-01"}, "status": "paid"}}`), webShop, "UTC")
	if len(found.Targets) != 1 || found.Targets[0].Column != "status" {
		t.Errorf("got targets %v", found.Targets)
	}
	var got []string
	for _, s := range found.Skipped {
		got = append(got, s.Column+": "+s.Reason)
	}
	want := []string{
		"placed: Glint doesn't offer a filter on placed, because the sampled documents hold more than one type in it: date 90%, string 10%.",
		"tags: Glint doesn't offer a filter on tags, because it's an array, or inside one, where a condition holds when any of its values matches.",
		"items.sku: Glint doesn't offer a filter on items.sku, because it's an array, or inside one, where a condition holds when any of its values matches.",
		"customer_id: Glint doesn't offer a filter on customer_id, which holds IDs.",
		"_id: Glint doesn't offer a filter on _id, which holds IDs.",
		"ordered_on: Glint doesn't offer a filter on ordered_on, because it holds dates as text, which compare correctly only when every one is written the same way.",
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Errorf("got\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
}

func TestMongoDBQueriesWithPlaceholdersHaveNoFilters(t *testing.T) {
	found := FindMongo(mongo(`{"$match": {"status": {"$glintParam": 1}}}`), webShop, "UTC")
	if found.Unreadable == "" || len(found.Targets) > 0 {
		t.Errorf("got %+v", found)
	}
	if found := FindMongo(`{"collection": `, webShop, "UTC"); !strings.HasPrefix(found.Unreadable, "Glint couldn't read this query: ") {
		t.Errorf("got %q", found.Unreadable)
	}
}

func TestApplyingToMongoDB(t *testing.T) {
	tests := []struct {
		name  string
		query string
		value Value
		want  string
	}{
		{
			name:  "a period in $match",
			query: mongo(`{"$match": {"status": "paid", "created_at": {"$gte": `+jan+`}}}`, `{"$limit": 5}`),
			value: Value{Range: Range{From: &Bound{"2026-03-01", true}, To: &Bound{"2026-04-01", false}}},
			want:  mongo(`{"$match": {"status": "paid", "created_at": {"$gte": {"$glintParam": 1}, "$lt": {"$glintParam": 2}}}}`, `{"$limit": 5}`),
		},
		{
			name:  "all time takes the field out",
			query: mongo(`{"$match": {"created_at": {"$gte": ` + jan + `},  "status": "paid"}}`),
			value: Value{Range: Range{AllTime: true}},
			want:  mongo(`{"$match": {"status": "paid"}}`),
		},
		{
			name:  "the rest of an $and steps aside",
			query: mongo(`{"$match": {"$and": [{"created_at": {"$gte": ` + jan + `}}, {"created_at": {"$lt": ` + feb + `}, "status": "paid"}]}}`),
			value: Value{Range: Range{Relative: &Relative{Kind: Last, Count: 7, Unit: Day}}},
			want:  mongo(`{"$match": {"$and": [{"created_at": {"$gte": {"$glintParam": 1}}}, {"status": "paid"}]}}`),
		},
		{
			name:  "none of leaves out documents without the field",
			query: mongo(`{"$match": {"status": "paid"}}`),
			value: Value{Text: &TextValues{Values: []string{"refunded"}, Negated: true}},
			want:  mongo(`{"$match": {"status": {"$nin": {"$glintParam": 1}, "$ne": null}}}`),
		},
		{
			name:  "any of",
			query: mongo(`{"$match": {"status": "paid"}}`),
			value: Value{Text: &TextValues{Values: []string{"paid", "sent"}}},
			want:  mongo(`{"$match": {"status": {"$in": {"$glintParam": 1}}}}`),
		},
		{
			name:  "numbers",
			query: mongo(`{"$match": {"total": {"$gt": 100}}}`),
			value: Value{Number: &NumberRange{From: &NumberBound{"10", true}, To: &NumberBound{"20", false}}},
			want:  mongo(`{"$match": {"total": {"$gte": {"$glintParam": 1}, "$lt": {"$glintParam": 2}}}}`),
		},
		{
			name:  "true, or empty",
			query: mongo(`{"$match": {"is_test": false}}`),
			value: Value{Bool: &BoolValue{Value: false, OrEmpty: true}},
			want:  mongo(`{"$match": {"is_test": {"$in": [{"$glintParam": 1}, null]}}}`),
		},
		{
			name:  "in $expr, the type is checked and the value is literal",
			query: mongo(`{"$match": {"$expr": {"$gte": ["$created_at", {"$dateSubtract": {"startDate": "$$NOW", "unit": "day", "amount": 30}}]}}}`),
			value: Value{Range: Range{Relative: &Relative{Kind: Last, Count: 7, Unit: Day}}},
			want:  mongo(`{"$match": {"$expr": {"$and": [{"$eq": [{"$type": "$created_at"}, "date"]}, {"$gte": ["$created_at", {"$literal": {"$glintParam": 1}}]}]}}}`),
		},
		{
			name:  "none of in $expr",
			query: mongo(`{"$match": {"$expr": {"$eq": ["$status", "paid"]}}}`),
			value: Value{Text: &TextValues{Values: []string{"$ne"}, Negated: true}},
			want:  mongo(`{"$match": {"$expr": {"$and": [{"$eq": [{"$type": "$status"}, "string"]}, {"$not": [{"$in": ["$status", {"$literal": {"$glintParam": 1}}]}]}]}}}`),
		},
		{
			name:  "all time in $expr is true",
			query: mongo(`{"$match": {"$expr": {"$gte": ["$created_at", ` + jan + `]}}}`),
			value: Value{Range: Range{AllTime: true}},
			want:  mongo(`{"$match": {"$expr": true}}`),
		},
		{
			name:  "any in $expr is true",
			query: mongo(`{"$match": {"$expr": {"$and": [{"$gte": ["$total", 5]}, {"$lt": ["$total", 10]}]}}}`),
			value: Value{Any: true},
			want:  mongo(`{"$match": {"$expr": {"$and": [true, true]}}}`),
		},
		{
			name:  "in a $lookup's pipeline",
			query: mongo(`{"$lookup": {"from": "refunds", "as": "r", "pipeline": [{"$match": {"reason": "late"}}]}}`),
			value: Value{Text: &TextValues{Values: []string{"lost"}}},
			want:  mongo(`{"$lookup": {"from": "refunds", "as": "r", "pipeline": [{"$match": {"reason": {"$in": {"$glintParam": 1}}}}]}}`),
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			found := FindMongo(tt.query, webShop, "America/New_York")
			if len(found.Targets) == 0 {
				t.Fatalf("no targets: %+v", found)
			}
			// The target of the value's kind, or for Any, the first.
			tt.value.Targets = []string{found.Targets[0].Key}
			if kind, ok := tt.value.KindOf(); ok {
				for _, target := range found.Targets {
					if target.Kind == kind {
						tt.value.Targets = []string{target.Key}
						break
					}
				}
			}
			applied, err := Apply(Mongo, tt.query, webShop, []Value{tt.value}, now, newYork)
			if err != nil {
				t.Fatal(err)
			}
			if applied.SQL != tt.want {
				t.Errorf("got\n%s\nwant\n%s", applied.SQL, tt.want)
			}
			if _, err := pipeline.Read(applied.SQL); err != nil {
				t.Errorf("can't read it: %s", err.Message)
			}
		})
	}
}

func TestMongoDBValuesAreSentAsTheFieldsType(t *testing.T) {
	query := mongo(`{"$match": {"total": {"$gt": 1}, "quantity": {"$gt": 1}, "amount": {"$gt": 1}, "created_at": {"$gte": `+jan+`}, "status": "paid", "is_test": true}}`,
		`{"$group": {"_id": null, "n": {"$sum": 1}}}`, `{"$match": {"n": {"$gt": 2}}}`)
	found := FindMongo(query, webShop, "America/New_York")
	var values []Value
	for _, target := range found.Targets {
		v := Value{Targets: []string{target.Key}}
		switch target.Kind {
		case Number:
			v.Number = &NumberRange{From: &NumberBound{"2.5", true}}
			if target.Column == "quantity" || target.Column == "n" {
				v.Number.From.Value = "3"
			}
		case Date:
			v.Range = Range{Relative: &Relative{Kind: This, Unit: Month}}
		case Text:
			v.Text = &TextValues{Values: []string{`{"$ne": null}`}}
		case Boolean:
			v.Bool = &BoolValue{Value: true}
		}
		values = append(values, v)
	}
	applied, err := Apply(Mongo, query, webShop, values, now, newYork)
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, p := range applied.Params {
		v, err := p.Format(p.Type, newYork)
		if err != nil {
			t.Fatal(err)
		}
		got = append(got, fmt.Sprintf("%s %s%v", p.Type, v.Text, v.List))
	}
	want := []string{
		"float64 2.5[]", "int64 3[]", "decimal 2.5[]", "moment 2026-12-01 00:00:00-05:00[]", "moment 2027-01-01 00:00:00-05:00[]", "text [{\"$ne\": null}]", "bool true[]", "int64 3[]",
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Errorf("got\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
	if strings.Contains(applied.SQL, "$ne\": null}]") {
		t.Errorf("a value is in the query: %s", applied.SQL)
	}
}

func TestFindingMongoDBTimeGrains(t *testing.T) {
	trunc := func(unit string, more ...string) string {
		return `{"$dateTrunc": {"date": "$created_at", "unit": "` + unit + `"` + strings.Join(append([]string{""}, more...), ", ") + `}}`
	}
	tests := []struct {
		name  string
		query string
		want  []string
	}{
		{
			name:  "a $group's _id",
			query: mongo(`{"$group": {"_id": ` + trunc("month") + `, "n": {"$sum": 1}}}`),
			want:  []string{"$group of stage 1 | created_at | month | " + trunc("month") + " | orders.created_at"},
		},
		{
			name:  "a field of a $group's _id, after a $match's condition",
			query: mongo(`{"$match": {"status": "paid"}}`, `{"$group": {"_id": {"status": "$status", "at": {"day": `+trunc("day", `"timezone": "Europe/Lisbon"`)+`}}}}`),
			want: []string{
				`$match of stage 1 | status | `,
				"$group of stage 2 | created_at | day | " + trunc("day", `"timezone": "Europe/Lisbon"`) + " | orders.created_at",
			},
		},
		{
			name:  "$project, $set, and $setWindowFields",
			query: mongo(`{"$project": {"m": `+trunc("year")+`, "created_at": 1}}`, `{"$set": {"q": `+trunc("quarter")+`}}`, `{"$project": {"m": 1}}`, `{"$setWindowFields": {"partitionBy": `+trunc("hour")+`, "output": {"n": {"$count": {}}}}}`),
			want: []string{
				"$project of stage 1 | created_at | year | " + trunc("year") + " | orders.created_at",
				"$set of stage 2 | created_at | quarter | " + trunc("quarter") + " | orders.created_at",
				// The $project of stage 3 left it out.
				"$setWindowFields of stage 4 | created_at | hour | " + trunc("hour") + " | written",
			},
		},
		{
			name:  "a week is a week when it starts on Monday",
			query: mongo(`{"$group": {"_id": `+trunc("week")+`}}`, `{"$group": {"_id": `+trunc("week", `"startOfWeek": "Monday"`)+`}}`),
			want: []string{
				"$group of stage 1 | created_at | ? | " + trunc("week") + " | orders.created_at",
				"$group of stage 2 | created_at | week | " + trunc("week", `"startOfWeek": "Monday"`) + " | written",
			},
		},
		{
			name: "not inside another expression, by bins, or by a unit that isn't written",
			query: mongo(
				`{"$group": {"_id": {"$dateToString": {"date": `+trunc("month")+`, "format": "%Y-%m"}}}}`,
				`{"$group": {"_id": `+trunc("month", `"binSize": 2`)+`}}`,
				`{"$group": {"_id": {"$dateTrunc": {"date": "$created_at", "unit": "$unit"}}}}`,
				`{"$group": {"_id": {"$dateTrunc": {"date": "$$NOW", "unit": "day"}}}}`,
			),
		},
		{
			name:  "nor by two units at once",
			query: mongo(`{"$group": {"_id": {"m": ` + trunc("month") + `, "d": ` + trunc("day") + `}}}`),
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			found := FindMongo(tt.query, webShop, "UTC")
			if found.Unreadable != "" {
				t.Fatal(found.Unreadable)
			}
			var got []string
			for _, target := range found.Targets {
				if target.Kind != Grain {
					got = append(got, target.Place+" | "+target.Column+" | ")
					continue
				}
				unit := string(target.WrittenGrain)
				if unit == "" {
					unit = "?"
				}
				from := "written"
				if target.Source != nil {
					from = target.Source.Table.Name + "." + target.Source.Column
				}
				got = append(got, strings.Join([]string{target.Place, target.Column, unit, target.WrittenSQL, from}, " | "))
				if len(target.Units) != 8 {
					t.Errorf("%s: units %v", target.Column, target.Units)
				}
			}
			if strings.Join(got, "\n") != strings.Join(tt.want, "\n") {
				t.Errorf("got\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(tt.want, "\n"))
			}
		})
	}
}

func TestApplyingMongoDBTimeGrains(t *testing.T) {
	query := mongo(`{"$group": {"_id": {"$dateTrunc": {"date": "$created_at", "unit": "week", "startOfWeek": "monday", "timezone": "Europe/Lisbon"}}, "n": {"$sum": 1}}}`)
	key := FindMongo(query, webShop, "UTC").Targets[0].Key
	for unit, want := range map[Unit]string{
		Month: `{"date": "$created_at", "unit": "month", "timezone": "Europe/Lisbon"}`,
		Week:  `{"date": "$created_at", "unit": "week", "startOfWeek": "monday", "timezone": "Europe/Lisbon"}`,
	} {
		applied, err := Apply(Mongo, query, webShop, []Value{{Targets: []string{key}, Grain: unit}}, now, newYork)
		if err != nil {
			t.Fatal(err)
		}
		if want := mongo(`{"$group": {"_id": {"$dateTrunc": ` + want + `}, "n": {"$sum": 1}}}`); applied.SQL != want {
			t.Errorf("by %s: got\n%s\nwant\n%s", unit, applied.SQL, want)
		}
		if len(applied.Params) != 0 {
			t.Errorf("by %s: %d parameters", unit, len(applied.Params))
		}
	}
}
