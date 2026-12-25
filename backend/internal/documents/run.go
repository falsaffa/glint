package documents

import (
	"context"

	"connectrpc.com/connect"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
)

// RunDocumentChart runs one of a document's charts with its fixed values. The
// SQL is the server's own, so reading a document never sends any.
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
	result, queryErr, err := s.Runner.Run(ctx, c.ConnectionID, c.SQL, fixedValues(c))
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
