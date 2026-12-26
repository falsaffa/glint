package documents

import (
	"context"
	"fmt"

	"connectrpc.com/connect"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/audit"
	"github.com/falsaffa/glint/backend/internal/chartcolors"
	"github.com/falsaffa/glint/backend/internal/charts"
	"github.com/falsaffa/glint/backend/internal/connections"
)

// RunDocumentChart runs one of a document's charts with its fixed values, or
// with values chosen for its filters after opening it. The SQL is the server's
// own, so reading a document never sends any.
func (s *Service) RunDocumentChart(ctx context.Context, req *connect.Request[glintv1.RunDocumentChartRequest]) (*connect.Response[glintv1.RunDocumentChartResponse], error) {
	_, result, queryErr, err := s.run(ctx, "run document chart", req.Msg)
	switch {
	case err != nil:
		return nil, err
	case queryErr != nil:
		return connect.NewResponse(&glintv1.RunDocumentChartResponse{Outcome: &glintv1.RunDocumentChartResponse_Error{Error: queryErr}}), nil
	}
	return connect.NewResponse(&glintv1.RunDocumentChartResponse{Outcome: &glintv1.RunDocumentChartResponse_Result{Result: result}}), nil
}

// ShowDocumentChart runs one of a document's charts as RunDocumentChart does,
// for an AI app to show it drawn by Glint. Its link opens the document, where
// the chart is.
func (s *Service) ShowDocumentChart(ctx context.Context, req *connect.Request[glintv1.ShowDocumentChartRequest]) (*connect.Response[glintv1.ShowDocumentChartResponse], error) {
	const action = "show document chart"
	c, result, queryErr, err := s.run(ctx, action, &glintv1.RunDocumentChartRequest{
		DocumentId: req.Msg.DocumentId, ChartId: req.Msg.ChartId, ChartFilters: req.Msg.ChartFilters, NoFixedValues: req.Msg.NoFixedValues,
	})
	switch {
	case err != nil:
		return nil, err
	case queryErr != nil:
		return connect.NewResponse(&glintv1.ShowDocumentChartResponse{Outcome: &glintv1.ShowDocumentChartResponse_Error{Error: queryErr}}), nil
	}
	colors, err := chartcolors.Get(ctx, s.Store.pool)
	if err != nil {
		return nil, fail(action, err)
	}
	shown, err := charts.Shown(ctx, c.Title, c.Config, result, colors, s.BaseURL.JoinPath("documents", req.Msg.DocumentId))
	if err != nil {
		return nil, fail(action, err)
	}
	return connect.NewResponse(&glintv1.ShowDocumentChartResponse{Outcome: &glintv1.ShowDocumentChartResponse_Chart{Chart: shown}}), nil
}

// run runs one of a document's charts, returning the chart, and its result or
// why its query failed.
func (s *Service) run(ctx context.Context, action string, req *glintv1.RunDocumentChartRequest) (InDocument, *glintv1.QueryResult, *glintv1.QueryError, error) {
	if !validID(req.DocumentId) {
		return InDocument{}, nil, nil, fail(action, ErrNotFound)
	}
	if !validID(req.ChartId) {
		return InDocument{}, nil, nil, fail(action, ErrChartNotFound)
	}
	c, err := s.Store.Chart(ctx, req.DocumentId, req.ChartId)
	if err != nil {
		return InDocument{}, nil, nil, fail(action, err)
	}
	if c.ConnectionID == "" {
		return InDocument{}, nil, nil, tell(connect.CodeFailedPrecondition, "This chart's database connection was deleted. Edit the document to choose another.")
	}
	values := fixedValues(c.Chart)
	if len(req.ChartFilters) > 0 || req.NoFixedValues {
		var message string
		if values, message = chosenValues(c.Chart, req.ChartFilters); message != "" {
			return c, nil, &glintv1.QueryError{Message: message}, nil
		}
	}
	result, queryErr, err := s.Runner.Run(audit.ForContent(ctx, c.Document, c.Title), c.ConnectionID, c.SQL, values)
	if err != nil {
		return c, nil, nil, fail(action, err)
	}
	return c, result, queryErr, nil
}

// fixedValues are a chart's fixed values, ready to run with. A value whose
// filter is gone is left out, though saving never keeps one.
func fixedValues(c Chart) []*glintv1.FilterValue {
	var out []*glintv1.FilterValue
	for _, v := range FixedToProto(c.FixedValues) {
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
