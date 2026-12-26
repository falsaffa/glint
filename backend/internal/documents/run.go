package documents

import (
	"context"
	"fmt"

	"connectrpc.com/connect"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/audit"
	"github.com/falsaffa/glint/backend/internal/charts"
	"github.com/falsaffa/glint/backend/internal/connections"
)

// RunDocumentChart runs one of a document's charts with its fixed values, or
// with values chosen for its filters after opening it. The SQL is the server's
// own, so reading a document never sends any.
func (s *Service) RunDocumentChart(ctx context.Context, req *connect.Request[glintv1.RunDocumentChartRequest]) (*connect.Response[glintv1.RunDocumentChartResponse], error) {
	const action = "run document chart"
	if !validID(req.Msg.DocumentId) {
		return nil, fail(action, ErrNotFound)
	}
	if !validID(req.Msg.ChartId) {
		return nil, fail(action, ErrChartNotFound)
	}
	c, err := s.Store.Chart(ctx, req.Msg.DocumentId, req.Msg.ChartId)
	if err != nil {
		return nil, fail(action, err)
	}
	if c.ConnectionID == "" {
		return nil, tell(connect.CodeFailedPrecondition, "This chart's database connection was deleted. Edit the document to choose another.")
	}
	values := fixedValues(c.Chart)
	if len(req.Msg.ChartFilters) > 0 || req.Msg.NoFixedValues {
		var message string
		if values, message = chosenValues(c.Chart, req.Msg.ChartFilters); message != "" {
			return connect.NewResponse(&glintv1.RunDocumentChartResponse{Outcome: &glintv1.RunDocumentChartResponse_Error{Error: &glintv1.QueryError{Message: message}}}), nil
		}
	}
	result, queryErr, err := s.Runner.Run(audit.ForContent(ctx, c.Document, c.Title), c.ConnectionID, c.SQL, values)
	switch {
	case err != nil:
		return nil, fail(action, err)
	case queryErr != nil:
		return connect.NewResponse(&glintv1.RunDocumentChartResponse{Outcome: &glintv1.RunDocumentChartResponse_Error{Error: queryErr}}), nil
	}
	return connect.NewResponse(&glintv1.RunDocumentChartResponse{Outcome: &glintv1.RunDocumentChartResponse_Result{Result: result}}), nil
}

// fixedValues are a chart's fixed values, ready to run with. A value whose
// filter is gone is left out, though saving never keeps one.
func fixedValues(c Chart) []*glintv1.FilterValue {
	var out []*glintv1.FilterValue
	for _, v := range fixedToProto(c.FixedValues) {
		for _, f := range c.Filters {
			if f.ID == v.FilterId {
				out = append(out, &glintv1.FilterValue{Targets: f.Targets, Name: f.Name, Value: v.Value.Value})
			}
		}
	}
	return out
}

// chosenValues are values chosen for a chart's own filters, ready to run with,
// or why they can't be. Each must be for one of its filters, once, and of its
// kind, as a fixed value must.
func chosenValues(c Chart, in []*glintv1.DashboardFilterValue) (values []*glintv1.FilterValue, message string) {
	own := map[string]charts.Filter{}
	for _, f := range c.Filters {
		own[f.ID] = f
	}
	for _, v := range in {
		f, ok := own[v.FilterId]
		switch {
		case !ok:
			return nil, "This chart doesn't have one of the filters any more. Open the document again to see its filters."
		case v.Value == nil || v.Value.Value == nil:
			return nil, fmt.Sprintf("Choose a value for the filter “%s”.", f.Name)
		}
		delete(own, v.FilterId)
		// A value Glint can't read is the runner's to explain, as for any query.
		value, err := connections.ValueFromProto(v.Value)
		if k, has := value.KindOf(); err == nil && has && k != f.KindOrDate() {
			return nil, fmt.Sprintf("The filter “%s” has another kind of value. Choose its value again.", f.Name)
		}
		values = append(values, &glintv1.FilterValue{Targets: f.Targets, Name: f.Name, Value: v.Value.Value})
	}
	return values, ""
}
