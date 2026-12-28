package connections

import (
	"context"
	"slices"

	"connectrpc.com/connect"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/pipeline"
)

// ReadSteps reads a MongoDB query's stages as steps. It doesn't run it.
func (s *Service) ReadSteps(ctx context.Context, req *connect.Request[glintv1.ReadStepsRequest]) (*connect.Response[glintv1.ReadStepsResponse], error) {
	if err := auth.RequireQueries(ctx); err != nil {
		return nil, err
	}
	query := req.Msg.Query
	q, readErr := pipeline.Read(query)
	if readErr != nil {
		return connect.NewResponse(&glintv1.ReadStepsResponse{Unreadable: readErr.Message}), nil
	}
	// The schema is read only for those who can query the connection.
	var before map[string]string
	if req.Msg.ConnectionId != "" {
		conn, err := s.queryable(ctx, req.Msg.ConnectionId)
		if err != nil {
			return nil, fail("read steps", err)
		}
		if !conn.language().hasSteps() {
			return nil, invalid("Only MongoDB queries have steps.")
		}
		if before, err = s.collectionFields(ctx, conn, q.Collection); err != nil {
			return nil, fail("read steps", err)
		}
	}
	steps, start, readErr := pipeline.ReadSteps(query, before)
	if readErr != nil {
		return connect.NewResponse(&glintv1.ReadStepsResponse{Unreadable: readErr.Message}), nil
	}
	chars := charOffsets(query)
	res := &glintv1.ReadStepsResponse{FieldsBefore: stepFieldsToProto(start)}
	for _, step := range steps {
		out := &glintv1.Step{
			Stage: step.Stage, Kind: step.Kind, Summary: step.Summary,
			Range:       &glintv1.TextRange{Start: chars(step.Start), End: chars(step.End)},
			FieldsAfter: stepFieldsToProto(step.After),
		}
		switch {
		case step.Group != nil:
			form := &glintv1.GroupForm{}
			for _, k := range step.Group.Keys {
				form.Keys = append(form.Keys, &glintv1.GroupKey{Name: k.Name, Field: k.Field, Unit: k.Unit, TimeZone: k.TimeZone})
			}
			for _, v := range step.Group.Values {
				form.Values = append(form.Values, &glintv1.GroupValue{Name: v.Name, Op: v.Op, Field: v.Field})
			}
			out.Form = &glintv1.Step_Group{Group: form}
		case step.Match != nil:
			form := &glintv1.MatchForm{}
			for _, c := range step.Match.Conditions {
				condition := &glintv1.MatchCondition{Field: c.Field, Op: c.Op}
				for _, v := range c.Values {
					condition.Values = append(condition.Values, &glintv1.MatchValue{Text: v.Text, Type: v.Type})
				}
				form.Conditions = append(form.Conditions, condition)
			}
			out.Form = &glintv1.Step_Match{Match: form}
		case step.Sort != nil:
			form := &glintv1.SortForm{}
			for _, k := range step.Sort.Keys {
				form.Keys = append(form.Keys, &glintv1.SortKey{Field: k.Field, Descending: k.Descending})
			}
			out.Form = &glintv1.Step_Sort{Sort: form}
		case step.Limit != nil:
			out.Form = &glintv1.Step_Limit{Limit: &glintv1.LimitForm{Limit: *step.Limit}}
		}
		res.Steps = append(res.Steps, out)
	}
	return connect.NewResponse(res), nil
}

// collectionFields are a collection's fields and their types, from the
// synced schema, or nil when it hasn't been synced.
func (s *Service) collectionFields(ctx context.Context, conn Connection, collection string) (map[string]string, error) {
	if collection == "" {
		return nil, nil
	}
	stored, err := s.Store.Schema(ctx, conn.ID)
	if err != nil {
		return nil, err
	}
	i := slices.IndexFunc(stored, func(t StoredTable) bool { return t.Name == collection })
	if i < 0 {
		return nil, nil
	}
	fields := make(map[string]string, len(stored[i].Columns))
	for _, c := range stored[i].Columns {
		fields[c.Name] = c.Type
	}
	return fields, nil
}

func stepFieldsToProto(f pipeline.StepFields) *glintv1.StepFields {
	out := &glintv1.StepFields{Known: f.Known}
	for _, field := range f.List {
		out.Fields = append(out.Fields, &glintv1.StepField{Name: field.Name, Type: field.Type})
	}
	return out
}

// stopAfter cuts a MongoDB query after a step, and keeps only the filter
// values whose targets are in the steps that are left. A value with none
// left is dropped, as its condition is in a step that won't run.
func (s *Service) stopAfter(ctx context.Context, connectionID, query string, step int, values []*glintv1.FilterValue) (string, []*glintv1.FilterValue, *glintv1.QueryError, error) {
	conn, err := s.get(ctx, connectionID)
	if err != nil {
		return "", nil, nil, fail("run query", err)
	}
	if !conn.language().hasSteps() {
		return "", nil, nil, invalid("Only MongoDB queries have steps.")
	}
	cut, cutErr := pipeline.Cut(query, step)
	if cutErr != nil {
		return "", nil, &glintv1.QueryError{Message: cutErr.Message, Position: cutErr.Position(query)}, nil
	}
	if len(values) == 0 {
		return cut, nil, nil, nil
	}
	found, err := s.FindTargets(ctx, connectionID, cut)
	if err != nil {
		return "", nil, nil, fail("run query", err)
	}
	left := map[string]bool{}
	for _, t := range found.Targets {
		left[t.Key] = true
	}
	var kept []*glintv1.FilterValue
	for _, v := range values {
		var targets []string
		for _, t := range v.Targets {
			if left[t] {
				targets = append(targets, t)
			}
		}
		if len(targets) > 0 {
			v = &glintv1.FilterValue{Targets: targets, Value: v.Value, Name: v.Name}
			kept = append(kept, v)
		}
	}
	return cut, kept, nil, nil
}
