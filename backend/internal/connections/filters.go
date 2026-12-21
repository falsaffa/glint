package connections

import (
	"context"
	"unicode/utf8"

	"connectrpc.com/connect"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/filters"
)

// FindFilters reads SQL for conditions a filter can change. It doesn't run it.
func (s *Service) FindFilters(ctx context.Context, req *connect.Request[glintv1.FindFiltersRequest]) (*connect.Response[glintv1.FindFiltersResponse], error) {
	var tables filters.Tables
	if id := req.Msg.ConnectionId; id != "" {
		if _, err := s.get(ctx, id); err != nil {
			return nil, fail("find filters", err)
		}
		stored, err := s.Store.Schema(ctx, id)
		if err != nil {
			return nil, fail("find filters", err)
		}
		tables = filters.Tables{}
		for _, t := range stored {
			columns := make(map[string]string, len(t.Columns))
			for _, c := range t.Columns {
				columns[c.Name] = c.Type
			}
			tables[filters.Table{Schema: t.Schema, Name: t.Name}] = columns
		}
	}

	sql := req.Msg.Sql
	found := filters.Find(sql, tables)
	res := &glintv1.FindFiltersResponse{Unreadable: found.Unreadable}
	chars := charOffsets(sql)
	for _, t := range found.Targets {
		out := &glintv1.FilterTarget{
			Target: t.Key, Place: t.Place, Column: t.Column, Written: TimeRangeToProto(t.Written), WrittenSql: t.WrittenSQL,
		}
		for _, c := range t.Conditions {
			out.Ranges = append(out.Ranges, &glintv1.TextRange{Start: chars(c.Start), End: chars(c.End)})
		}
		res.Targets = append(res.Targets, out)
	}
	return connect.NewResponse(res), nil
}

// charOffsets converts byte offsets in s into offsets in Unicode characters.
func charOffsets(s string) func(int) int32 {
	return func(b int) int32 { return int32(utf8.RuneCountInString(s[:b])) }
}

var unitsToProto = map[filters.Unit]glintv1.TimeUnit{
	filters.Day: glintv1.TimeUnit_TIME_UNIT_DAY, filters.Week: glintv1.TimeUnit_TIME_UNIT_WEEK,
	filters.Month: glintv1.TimeUnit_TIME_UNIT_MONTH, filters.Quarter: glintv1.TimeUnit_TIME_UNIT_QUARTER,
	filters.Year: glintv1.TimeUnit_TIME_UNIT_YEAR,
}

var kindsToProto = map[filters.RelativeKind]glintv1.RelativeKind{
	filters.Last: glintv1.RelativeKind_RELATIVE_KIND_LAST, filters.This: glintv1.RelativeKind_RELATIVE_KIND_THIS,
	filters.Previous: glintv1.RelativeKind_RELATIVE_KIND_PREVIOUS,
}

// TimeRangeToProto writes a period for the API. A nil period stays nil.
func TimeRangeToProto(r *filters.Range) *glintv1.TimeRange {
	switch {
	case r == nil:
		return nil
	case r.AllTime:
		return &glintv1.TimeRange{Range: &glintv1.TimeRange_AllTime{AllTime: &glintv1.AllTime{}}}
	case r.Relative != nil:
		return &glintv1.TimeRange{Range: &glintv1.TimeRange_Relative{Relative: &glintv1.RelativeRange{
			Kind: kindsToProto[r.Relative.Kind], Count: int32(r.Relative.Count), Unit: unitsToProto[r.Relative.Unit],
		}}}
	}
	bound := func(b *filters.Bound) *glintv1.TimeBound {
		if b == nil {
			return nil
		}
		return &glintv1.TimeBound{Value: b.Value, Inclusive: b.Inclusive}
	}
	return &glintv1.TimeRange{Range: &glintv1.TimeRange_Absolute{Absolute: &glintv1.AbsoluteRange{From: bound(r.From), To: bound(r.To)}}}
}
