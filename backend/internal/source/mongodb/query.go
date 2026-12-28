package mongodb

import (
	"context"
	"errors"
	"fmt"
	"time"

	"go.mongodb.org/mongo-driver/v2/bson"
	"go.mongodb.org/mongo-driver/v2/mongo"
	"go.mongodb.org/mongo-driver/v2/mongo/options"

	"github.com/falsaffa/glint/backend/internal/pipeline"
	"github.com/falsaffa/glint/backend/internal/source"
)

// comment marks Glint's queries in MongoDB's logs and profiler.
const comment = "glint"

// codeTimedOut is MongoDB's MaxTimeMSExpired.
const codeTimedOut = 50

// Query runs a pipeline: the JSON that pipeline.Read reads, checked against
// the stages Glint allows. It's the only place Glint runs one.
func (cfg Config) Query(ctx context.Context, text string, params []source.Param, limits source.Limits) (*source.Result, error) {
	stages, collection, err := cfg.prepare(text, params)
	if err != nil {
		return nil, err
	}
	client, release, err := cfg.use()
	if err != nil {
		return nil, err
	}
	defer release()
	caller := ctx
	// The deadline also goes to MongoDB, as maxTimeMS, in case Glint stops.
	ctx, stop := context.WithTimeout(ctx, limits.Duration)
	defer stop()
	start := time.Now()
	result, err := run(ctx, client.Database(cfg.Database), collection, stages, cfg, limits)
	switch {
	case err == nil:
		result.Duration = time.Since(start)
		return result, nil
	case caller.Err() != nil:
		return nil, caller.Err()
	}
	var cmd mongo.CommandError
	switch {
	case timedOut(ctx, err):
		// The driver's own message names the server.
		return nil, &source.QueryError{Message: fmt.Sprintf("The query was cancelled because it ran for longer than %s.", limits.Duration)}
	case errors.As(err, &cmd) && cmd.Code != 13 && cmd.Code != 18:
		return nil, &source.QueryError{Message: cmd.Message, Detail: "MongoDB's code: " + cmd.Name, Code: cmd.Name}
	}
	return nil, explain(cfg, err)
}

// timedOut says whether a query stopped at the time limit that ctx holds. The
// driver stops a little before the deadline, when it expects MongoDB's answer
// to take longer than what's left, and says that the deadline was exceeded.
func timedOut(ctx context.Context, err error) bool {
	var cmd mongo.CommandError
	return ctx.Err() != nil || errors.Is(err, context.DeadlineExceeded) || errors.As(err, &cmd) && cmd.Code == codeTimedOut
}

// prepare reads and checks a query, and makes its stages.
func (cfg Config) prepare(text string, params []source.Param) (bson.A, any, error) {
	refuse := func(e *pipeline.Error) error {
		return &source.QueryError{Message: e.Message, Hint: e.Hint, Position: e.Position(text)}
	}
	q, perr := pipeline.Read(text)
	if perr != nil {
		return nil, nil, refuse(perr)
	}
	if perr := check(q, cfg.Database); perr != nil {
		return nil, nil, refuse(perr)
	}
	values, err := paramValues(params)
	if err != nil {
		return nil, nil, err
	}
	var stages bson.A
	used := make([]bool, len(values))
	for _, stage := range q.Stages() {
		var doc bson.D
		if err := bson.UnmarshalExtJSON([]byte(text[stage.Start:stage.End]), false, &doc); err != nil {
			return nil, nil, refuse(&pipeline.Error{Message: "MongoDB can't read this stage: " + err.Error() + ".", Offset: stage.Start})
		}
		filled, err := fill(doc, values, used)
		if err != nil {
			return nil, nil, err
		}
		stages = append(stages, filled)
	}
	for i, ok := range used {
		if !ok {
			return nil, nil, fmt.Errorf("parameter %d isn't in the query", i+1)
		}
	}
	// A pipeline of its own documents runs on the database.
	var collection any = q.Collection
	if q.Collection == "" {
		collection = 1
	}
	return stages, collection, nil
}

// run sends the aggregate command, and reads at most what the limits allow.
func run(ctx context.Context, db *mongo.Database, collection any, stages bson.A, cfg Config, limits source.Limits) (*source.Result, error) {
	// One more than the limit says whether there are more, and MongoDB stops there.
	stages = append(stages, bson.D{{Key: "$limit", Value: limits.Rows + 1}})
	command := bson.D{
		{Key: "aggregate", Value: collection},
		{Key: "pipeline", Value: stages},
		{Key: "cursor", Value: bson.D{}},
		{Key: "comment", Value: comment},
	}
	// The driver's Aggregate leaves maxTimeMS out, and a command takes it from
	// the context's deadline. A command doesn't take the client's Read from.
	cursor, err := db.RunCommandCursor(ctx, command, options.RunCmd().SetReadPreference(cfg.readPreference()))
	if err != nil {
		return nil, err
	}
	defer cursor.Close(context.WithoutCancel(ctx))
	var docs []bson.Raw
	size, truncated := 0, false
	for cursor.Next(ctx) {
		if len(docs) == limits.Rows || size+len(cursor.Current) > limits.Bytes {
			truncated = true
			break
		}
		size += len(cursor.Current)
		docs = append(docs, append(bson.Raw(nil), cursor.Current...))
	}
	if err := cursor.Err(); err != nil {
		return nil, err
	}
	result := table(docs)
	result.Truncated = result.Truncated || truncated
	return result, nil
}
