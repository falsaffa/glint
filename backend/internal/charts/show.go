package charts

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"slices"
	"strings"

	"connectrpc.com/connect"
	"github.com/jackc/pgx/v5"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/analysis"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/chartcolors"
	"github.com/falsaffa/glint/backend/internal/connections"
	"github.com/falsaffa/glint/backend/internal/folders"
)

// Shown puts together what it takes to draw a chart outside the website, from
// its config and what its query returned.
func Shown(ctx context.Context, name, config string, result *glintv1.QueryResult, colors chartcolors.Colors, link *url.URL) (*glintv1.ShownChart, error) {
	out := &glintv1.ShownChart{
		Name: name, Config: config, Result: result, Colors: colors.ToProto(), Url: link.String(),
	}
	kept := keptLines(config)
	if len(kept) == 0 {
		return out, nil
	}
	request := AnalysisRequest(config, result)
	answers := make([]json.RawMessage, len(kept))
	for i, lines := range kept {
		// The other choices come from the config, as when the website draws the chart.
		request.Choices = analysis.Choices{Series: &lines.Series, Group: lines.Group}
		answer, err := analysis.RunJSON(ctx, request)
		if err != nil {
			return nil, err
		}
		answers[i] = answer
	}
	all, err := json.Marshal(answers)
	if err != nil {
		return nil, err
	}
	out.Analysis = string(all)
	return out, nil
}

// seriesLines are the lines from Analyze that a chart keeps for one series.
type seriesLines struct {
	Series      int
	Group       *string
	Show        []string
	Percentiles []float64
}

// maxKeptLines is the most series that can have lines. The website's config.ts
// has the same limit, and refuses a chart with more.
const maxKeptLines = 20

// keptLines lists the lines from Analyze that a chart keeps, for each series
// that its config has them for, in that order. It's empty if none are drawn.
func keptLines(config string) []seriesLines {
	var chart struct {
		Type     string
		Analysis *struct {
			seriesLines
			Others []seriesLines
		}
	}
	if json.Unmarshal([]byte(config), &chart) != nil || chart.Type != "series" || chart.Analysis == nil {
		return nil
	}
	all := append([]seriesLines{chart.Analysis.seriesLines}, chart.Analysis.Others...)
	drawn := slices.ContainsFunc(all, func(lines seriesLines) bool { return len(lines.Show) > 0 || len(lines.Percentiles) > 0 })
	if !drawn || len(all) > maxKeptLines {
		return nil
	}
	return all
}

// ShowChart runs a saved chart, for an AI app to draw.
func (s *Service) ShowChart(ctx context.Context, req *connect.Request[glintv1.ShowChartRequest]) (*connect.Response[glintv1.ShowChartResponse], error) {
	const action = "show chart"
	c, result, queryErr, err := s.run(ctx, action, req.Msg.ChartId, req.Msg.Filters)
	switch {
	case err != nil:
		return nil, err
	case queryErr != nil:
		return connect.NewResponse(&glintv1.ShowChartResponse{Outcome: &glintv1.ShowChartResponse_Error{Error: queryErr}}), nil
	}
	link := s.BaseURL.JoinPath("charts", c.ID)
	values := url.Values{}
	for _, f := range req.Msg.Filters {
		AddToAddress(values, f.FilterId, f)
	}
	link.RawQuery = values.Encode()
	shown, err := s.shown(ctx, c.Name, c.Config, result, link)
	if err != nil {
		return nil, fail(action, err)
	}
	return connect.NewResponse(&glintv1.ShowChartResponse{Outcome: &glintv1.ShowChartResponse_Chart{Chart: shown}}), nil
}

// ShowNewChart runs SQL and keeps how it's drawn, so that its link can open it.
// The rows aren't kept.
func (s *Service) ShowNewChart(ctx context.Context, req *connect.Request[glintv1.ShowNewChartRequest]) (*connect.Response[glintv1.ShowNewChartResponse], error) {
	const action = "show new chart"
	name, err := folders.CleanName(req.Msg.Name)
	if err != nil {
		return nil, err
	}
	if !validID(req.Msg.ConnectionId) {
		return nil, fail(action, ErrNoConnection)
	}
	if err := CheckSQL(req.Msg.Query); err != nil {
		return nil, err
	}
	if err := CheckConfig(req.Msg.Config); err != nil {
		return nil, err
	}
	if err := s.requireOwnQuery(ctx, req.Msg.ConnectionId); err != nil {
		if connect.CodeOf(err) == connect.CodePermissionDenied {
			if err := s.Store.recordRefused(ctx, req.Msg.ConnectionId, req.Msg.Query); err != nil {
				return nil, fail(action, err)
			}
		}
		return nil, fail(action, err)
	}
	result, queryErr, err := s.Runner.Run(ctx, req.Msg.ConnectionId, req.Msg.Query, nil)
	switch {
	case err != nil:
		return nil, fail(action, err)
	case queryErr != nil:
		return connect.NewResponse(&glintv1.ShowNewChartResponse{Outcome: &glintv1.ShowNewChartResponse_Error{Error: queryErr}}), nil
	}
	if err := CheckColumns(req.Msg.Config, result); err != nil {
		return nil, err
	}
	in := Input{Name: name, ConnectionID: req.Msg.ConnectionId, SQL: req.Msg.Query, Config: req.Msg.Config}
	id, err := s.Store.KeepShown(ctx, auth.CurrentUser(ctx).ID, in)
	if err != nil {
		return nil, fail(action, err)
	}
	shown, err := s.shown(ctx, in.Name, in.Config, result, s.BaseURL.JoinPath("shown", id))
	if err != nil {
		return nil, fail(action, err)
	}
	return connect.NewResponse(&glintv1.ShowNewChartResponse{
		Outcome: &glintv1.ShowNewChartResponse_Chart{Chart: shown},
		Context: connections.ContextForSQL(ctx, s.Context, in.ConnectionID, in.SQL),
	}), nil
}

// GetShownChart opens a chart from its link, for whoever it was shown to.
func (s *Service) GetShownChart(ctx context.Context, req *connect.Request[glintv1.GetShownChartRequest]) (*connect.Response[glintv1.GetShownChartResponse], error) {
	const action = "get shown chart"
	if !validID(req.Msg.Id) {
		return nil, errShownGone
	}
	in, err := s.Store.Shown(ctx, auth.CurrentUser(ctx).ID, req.Msg.Id)
	switch {
	case errors.Is(err, ErrNotFound):
		return nil, errShownGone
	case err != nil:
		return nil, fail(action, err)
	}
	// It has SQL, which nobody gets for a database they can no longer query.
	if err := s.requireOwnQuery(ctx, in.ConnectionID); err != nil {
		return nil, fail(action, err)
	}
	return connect.NewResponse(&glintv1.GetShownChartResponse{Chart: &glintv1.ChartInput{
		Name: in.Name, ConnectionId: in.ConnectionID, Query: in.SQL, Config: in.Config,
	}}), nil
}

var errShownGone = tell(connect.CodeNotFound, "This link doesn't open a chart. Links to charts from an AI app work for 30 days, and only for the person the app showed them to.")

func (s *Service) shown(ctx context.Context, name, config string, result *glintv1.QueryResult, link *url.URL) (*glintv1.ShownChart, error) {
	colors, err := s.Store.Colors(ctx)
	if err != nil {
		return nil, err
	}
	return Shown(ctx, name, config, result, colors, link)
}

// requireOwnQuery refuses someone who can't write SQL for a connection.
func (s *Service) requireOwnQuery(ctx context.Context, connectionID string) error {
	ok, err := s.Store.CanQuery(ctx, connectionID)
	if err != nil {
		return err
	}
	if !ok {
		return tell(connect.CodePermissionDenied, "You can't query this database. Ask an admin for Can query on it.")
	}
	return nil
}

// CheckColumns refuses a chart that names a column its query didn't return. The
// website shows people the same as they edit, but an AI app never sees the chart.
func CheckColumns(config string, result *glintv1.QueryResult) error {
	var chart any
	if err := json.Unmarshal([]byte(config), &chart); err != nil {
		return invalid("The chart config must be a JSON object.")
	}
	var names []string
	have := map[string]bool{}
	for _, c := range result.Columns {
		names = append(names, fmt.Sprintf("%q", c.Name))
		have[c.Name] = true
	}
	for _, name := range columnsIn(chart) {
		if !have[name] {
			return invalid(fmt.Sprintf("The chart config names a column %q, which the query doesn't return. It returns %s.", name, strings.Join(names, ", ")))
		}
	}
	return nil
}

// columnsIn lists the columns that a chart config names, wherever it does. The
// website's config.ts says where that is, and a test checks this against it.
func columnsIn(value any) []string {
	var out []string
	switch value := value.(type) {
	case []any:
		for _, item := range value {
			out = append(out, columnsIn(item)...)
		}
	case map[string]any:
		for key, item := range value {
			name, isText := item.(string)
			switch {
			case key == "names" || key == "colors":
				// Their keys are values from the data, which could be anything.
			case isText && (key == "column" || key == "pointName" || key == "goal"):
				out = append(out, name)
			default:
				out = append(out, columnsIn(item)...)
			}
		}
	}
	return out
}

// KeepShown keeps a chart that an AI app showed someone, and returns its id. The
// same chart shown again keeps its id, and those older than 30 days are deleted.
func (s *Store) KeepShown(ctx context.Context, userID string, in Input) (id string, err error) {
	err = pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `DELETE FROM shown_charts WHERE created_at < now() - interval '30 days'`); err != nil {
			return err
		}
		err := tx.QueryRow(ctx, `
			UPDATE shown_charts SET created_at = now()
			WHERE id = (
				SELECT id FROM shown_charts
				WHERE user_id = $1 AND name = $2 AND connection_id = $3 AND sql = $4 AND config = $5::jsonb
				ORDER BY created_at DESC LIMIT 1
			)
			RETURNING id`, userID, in.Name, in.ConnectionID, in.SQL, in.Config).Scan(&id)
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		return tx.QueryRow(ctx, `
			INSERT INTO shown_charts (user_id, name, connection_id, sql, config)
			VALUES ($1, $2, $3, $4, $5::jsonb) RETURNING id`, userID, in.Name, in.ConnectionID, in.SQL, in.Config).Scan(&id)
	})
	return id, constraint(err)
}

// Shown returns a chart that an AI app showed this user in the last 30 days.
func (s *Store) Shown(ctx context.Context, userID, id string) (Input, error) {
	var in Input
	err := s.pool.QueryRow(ctx, `
		SELECT name, connection_id, sql, config::text FROM shown_charts
		WHERE id = $1 AND user_id = $2 AND created_at >= now() - interval '30 days'`, id, userID).
		Scan(&in.Name, &in.ConnectionID, &in.SQL, &in.Config)
	if errors.Is(err, pgx.ErrNoRows) {
		return Input{}, ErrNotFound
	}
	return in, err
}
