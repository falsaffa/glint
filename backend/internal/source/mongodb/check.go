package mongodb

import (
	"strconv"

	"github.com/falsaffa/glint/backend/internal/pipeline"
)

// allowed are the stages Glint runs. They're allowed by name, so that a stage
// MongoDB adds later stays refused until someone has looked at it.
var allowed = map[string]bool{
	"$match": true, "$project": true, "$addFields": true, "$set": true, "$unset": true, "$group": true,
	"$sort": true, "$limit": true, "$skip": true, "$count": true, "$unwind": true, "$lookup": true,
	"$graphLookup": true, "$unionWith": true, "$facet": true, "$bucket": true, "$bucketAuto": true,
	"$sortByCount": true, "$replaceRoot": true, "$replaceWith": true, "$sample": true,
	"$setWindowFields": true, "$densify": true, "$fill": true, "$redact": true, "$geoNear": true,
	"$documents": true, "$search": true, "$searchMeta": true, "$vectorSearch": true,
}

// refused says why Glint doesn't run a stage that MongoDB has.
var refused = map[string]string{
	"$out":               "Glint doesn't run $out, which writes to a collection.",
	"$merge":             "Glint doesn't run $merge, which writes to a collection.",
	"$currentOp":         "Glint doesn't run $currentOp, which shows the queries running on the server, including other people's.",
	"$listSessions":      "Glint doesn't run $listSessions, which reads about the server rather than the data.",
	"$listLocalSessions": "Glint doesn't run $listLocalSessions, which reads about the server rather than the data.",
	"$collStats":         "Glint doesn't run $collStats, which reads about the server rather than the data.",
	"$indexStats":        "Glint doesn't run $indexStats, which reads about the server rather than the data.",
	"$planCacheStats":    "Glint doesn't run $planCacheStats, which shows the shapes of other people's queries.",
	"$changeStream":      "Glint doesn't run $changeStream, which never ends.",
}

// javaScript are the operators that run JavaScript on the server, which even
// a user who can only read may do.
var javaScript = map[string]bool{"$where": true, "$function": true, "$accumulator": true}

// check refuses a query that Glint won't run, pointing at why.
func check(q *pipeline.Query, database string) *pipeline.Error {
	if err := checkStages(q.Stages(), database); err != nil {
		return err
	}
	var found *pipeline.Error
	pipeline.Walk(q.Pipeline, func(n *pipeline.Node) bool {
		for _, f := range n.Fields {
			if javaScript[f.Key] {
				found = &pipeline.Error{
					Message: "Glint doesn't run " + f.Key + ", which runs JavaScript on the server.",
					Offset:  f.KeyStart,
				}
				return false
			}
		}
		return true
	})
	return found
}

func checkStages(stages []*pipeline.Node, database string) *pipeline.Error {
	for _, stage := range stages {
		field := stage.Fields[0]
		name, body := field.Key, field.Value
		if why, ok := refused[name]; ok {
			return &pipeline.Error{Message: why, Offset: field.KeyStart}
		}
		if !allowed[name] {
			return &pipeline.Error{Message: strconv.Quote(name) + " isn't a stage that Glint runs.", Offset: field.KeyStart}
		}
		var inner *pipeline.Node
		switch name {
		case "$lookup":
			if err := sameDatabase(body.Get("from"), database); err != nil {
				return err
			}
			inner = body.Get("pipeline")
		case "$graphLookup":
			if err := sameDatabase(body.Get("from"), database); err != nil {
				return err
			}
		case "$unionWith":
			if body.Kind == pipeline.Object {
				if err := sameDatabase(body.Get("coll"), database); err != nil {
					return err
				}
				inner = body.Get("pipeline")
			}
		case "$facet":
			if body.Kind == pipeline.Object {
				for _, f := range body.Fields {
					if err := checkInner(f.Value, database); err != nil {
						return err
					}
				}
			}
		}
		if err := checkInner(inner, database); err != nil {
			return err
		}
	}
	return nil
}

// checkInner checks a pipeline inside a stage. MongoDB refuses one that isn't
// a list of stages, with its own message.
func checkInner(inner *pipeline.Node, database string) *pipeline.Error {
	if inner == nil || inner.Kind != pipeline.Array {
		return nil
	}
	for _, stage := range inner.Items {
		if stage.Kind != pipeline.Object || len(stage.Fields) != 1 {
			return &pipeline.Error{Message: `Each stage is an object with its name, such as {"$match": {…}}.`, Offset: stage.Start}
		}
	}
	return checkStages(inner.Items, database)
}

// sameDatabase refuses a collection in another database, which the
// connection's access and schema don't cover.
func sameDatabase(from *pipeline.Node, database string) *pipeline.Error {
	if from == nil || from.Kind != pipeline.Object {
		return nil
	}
	if db := from.Get("db"); db != nil && !(db.Kind == pipeline.String && db.Text == database) {
		return &pipeline.Error{Message: "Glint reads only this connection's database, " + strconv.Quote(database) + ".", Offset: db.Start}
	}
	return nil
}
