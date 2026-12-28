package dashboards

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"

	"connectrpc.com/connect"
	"github.com/google/uuid"
	"google.golang.org/protobuf/types/known/timestamppb"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/access"
	"github.com/falsaffa/glint/backend/internal/audit"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/charts"
	"github.com/falsaffa/glint/backend/internal/connections"
	"github.com/falsaffa/glint/backend/internal/folders"
)

const (
	// Columns is the grid's width, in grid boxes.
	Columns = 32
	// MaxCharts is the most charts a dashboard can hold.
	MaxCharts = 50
	// MaxTexts is the most text sections a dashboard can hold, and MaxText how
	// many characters each can.
	MaxTexts, MaxText = 50, 10_000
	// MaxRow is the lowest row a chart can start on, far below any real dashboard.
	MaxRow = 20_000
	// MinWidth and MinHeight keep a chart big enough to read.
	MinWidth, MinHeight = 4, 4
	// MinTextHeight is enough for a heading.
	MinTextHeight = 2
	// MaxHeight keeps a chart from being taller than a screen.
	MaxHeight = 48
)

// Runner reads and runs SQL on a chart's database. connections.Service is one.
type Runner interface {
	charts.TargetFinder
	charts.ValueLister
	RunKept(ctx context.Context, connectionID, sql string, values []*glintv1.FilterValue, keep connections.Keep) (result *glintv1.QueryResult, ranAt time.Time, queryErr *glintv1.QueryError, err error)
}

// Service implements DashboardService.
type Service struct {
	Store  *Store
	Runner Runner
	// BaseURL is the address people open Glint at, for links to charts.
	BaseURL *url.URL
}

func toProto(d Dashboard) *glintv1.Dashboard {
	out := &glintv1.Dashboard{
		Id: d.ID, FolderId: d.FolderID, Name: d.Name, Description: d.Description, Version: d.Version,
		CreatedBy: d.CreatedBy, CreatedAt: timestamppb.New(d.CreatedAt),
		UpdatedBy: d.UpdatedBy, UpdatedAt: timestamppb.New(d.UpdatedAt),
		Settings: &glintv1.DashboardSettings{CacheMinutes: d.CacheMinutes}, DefaultCacheMinutes: d.DefaultCacheMinutes,
	}
	for _, c := range d.Charts {
		out.Charts = append(out.Charts, ChartToProto(c))
	}
	out.Texts, out.Filters = TextsToProto(d.Texts), FiltersToProto(d.Filters)
	return out
}

func placeToProto(p Place) *glintv1.GridPlace {
	return &glintv1.GridPlace{Column: p.Column, Row: p.Row, Width: p.Width, Height: p.Height}
}

// ChartToProto writes one of a dashboard's charts for the API, without whether
// the caller can query it.
func ChartToProto(c Chart) *glintv1.DashboardChart {
	return &glintv1.DashboardChart{
		Id: c.ID, Title: c.Title, Description: c.Description, ConnectionId: c.ConnectionID, Query: c.SQL, Config: c.Config,
		Place: placeToProto(c.Place), Filters: charts.FiltersToProto(c.Filters),
	}
}

// TextsToProto writes a dashboard's text for the API.
func TextsToProto(list []Text) []*glintv1.DashboardText {
	var out []*glintv1.DashboardText
	for _, t := range list {
		out = append(out, &glintv1.DashboardText{
			Id: t.ID, Markdown: t.Markdown, Padding: paddingToProto(t.Padding), Place: placeToProto(t.Place),
		})
	}
	return out
}

// present writes a dashboard for the API, with the caller's access to it.
// Viewers never get its charts' SQL. Someone who has the dashboard only
// through its own grants doesn't learn its folder.
func (s *Service) present(ctx context.Context, d Dashboard) (*glintv1.Dashboard, error) {
	level, folder, err := s.Store.Levels(ctx, d)
	if err != nil {
		return nil, err
	}
	out := toProto(d)
	out.Access = level.ToProto()
	out.FolderAccess = folder.ToProto()
	if folder == access.None {
		out.FolderId = ""
	}
	viewer := auth.CurrentUser(ctx).Role == auth.RoleViewer
	for _, c := range out.Charts {
		if viewer {
			c.Query = ""
		}
		if c.CanQuery, err = s.Store.CanQuery(ctx, c.ConnectionId); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// requireQuery refuses charts whose SQL is new or changed, on connections the
// user can't query. old is the dashboard as saved, or nil for a new one.
// Saved SQL runs without Can query, but writing SQL needs it.
func (s *Service) requireQuery(ctx context.Context, old *Dashboard, in Input) error {
	saved := map[string]Chart{}
	if old != nil {
		for _, c := range old.Charts {
			saved[c.ID] = c
		}
	}
	for _, c := range in.Charts {
		if was, ok := saved[c.ID]; ok && was.SQL == c.SQL && was.ConnectionID == c.ConnectionID {
			continue
		}
		if c.ConnectionID == "" {
			continue
		}
		ok, err := s.Store.CanQuery(ctx, c.ConnectionID)
		if err != nil {
			return err
		}
		if !ok {
			return tell(connect.CodePermissionDenied, fmt.Sprintf("You can't query the database of “%s”, so its SQL can't be new or change. Ask an admin for Can query on it.", c.Title))
		}
	}
	return nil
}

func (s *Service) GetDashboard(ctx context.Context, req *connect.Request[glintv1.GetDashboardRequest]) (*connect.Response[glintv1.GetDashboardResponse], error) {
	if !validID(req.Msg.Id) {
		return nil, fail("get dashboard", ErrNotFound)
	}
	d, err := s.Store.Get(ctx, auth.CurrentUser(ctx).ID, req.Msg.Id)
	if err != nil {
		return nil, fail("get dashboard", err)
	}
	out, err := s.present(ctx, d)
	if err != nil {
		return nil, fail("present dashboard", err)
	}
	return connect.NewResponse(&glintv1.GetDashboardResponse{Dashboard: out}), nil
}

func (s *Service) CreateDashboard(ctx context.Context, req *connect.Request[glintv1.CreateDashboardRequest]) (*connect.Response[glintv1.CreateDashboardResponse], error) {
	in, err := CheckInput(req.Msg.Input)
	if err != nil {
		return nil, err
	}
	if err := s.checkTargets(ctx, in); err != nil {
		return nil, fail("create dashboard", err)
	}
	var cacheMinutes *int32
	if req.Msg.Settings != nil {
		cacheMinutes = req.Msg.Settings.CacheMinutes
	}
	if err := CheckCacheMinutes(cacheMinutes); err != nil {
		return nil, err
	}
	if !validID(req.Msg.FolderId) {
		return nil, fail("create dashboard", folders.ErrNotFound)
	}
	if err := s.requireQuery(ctx, nil, in); err != nil {
		return nil, fail("create dashboard", err)
	}
	d, err := s.Store.Create(ctx, auth.CurrentUser(ctx).ID, req.Msg.FolderId, in, cacheMinutes)
	if err != nil {
		return nil, fail("create dashboard", err)
	}
	out, err := s.present(ctx, d)
	if err != nil {
		return nil, fail("present dashboard", err)
	}
	return connect.NewResponse(&glintv1.CreateDashboardResponse{Dashboard: out}), nil
}

func (s *Service) UpdateDashboard(ctx context.Context, req *connect.Request[glintv1.UpdateDashboardRequest]) (*connect.Response[glintv1.UpdateDashboardResponse], error) {
	in, err := CheckInput(req.Msg.Input)
	if err != nil {
		return nil, err
	}
	if err := s.checkTargets(ctx, in); err != nil {
		return nil, fail("update dashboard", err)
	}
	if !validID(req.Msg.Id) {
		return nil, fail("update dashboard", ErrNotFound)
	}
	old, err := s.Store.Get(ctx, auth.CurrentUser(ctx).ID, req.Msg.Id)
	if err != nil {
		return nil, fail("update dashboard", err)
	}
	if err := s.requireQuery(ctx, &old, in); err != nil {
		return nil, fail("update dashboard", err)
	}
	d, err := s.Store.Update(ctx, auth.CurrentUser(ctx).ID, req.Msg.Id, req.Msg.Version, req.Msg.Overwrite, in)
	if err != nil {
		return nil, fail("update dashboard", err)
	}
	out, err := s.present(ctx, d)
	if err != nil {
		return nil, fail("present dashboard", err)
	}
	return connect.NewResponse(&glintv1.UpdateDashboardResponse{Dashboard: out}), nil
}

func (s *Service) UpdateDashboardChart(ctx context.Context, req *connect.Request[glintv1.UpdateDashboardChartRequest]) (*connect.Response[glintv1.UpdateDashboardChartResponse], error) {
	const action = "update dashboard chart"
	if req.Msg.Chart == nil {
		return nil, invalid("Send the chart to save.")
	}
	if !validID(req.Msg.DashboardId) {
		return nil, fail(action, ErrNotFound)
	}
	if !validID(req.Msg.Chart.Id) {
		return nil, fail(action, ErrChartNotFound)
	}
	c, err := CheckChartContent(req.Msg.Chart)
	if err != nil {
		return nil, err
	}
	userID := auth.CurrentUser(ctx).ID
	// The chart as saved, which also checks that the user can see the dashboard.
	was, err := s.Store.Chart(ctx, userID, req.Msg.DashboardId, c.ID)
	if err != nil {
		return nil, fail(action, err)
	}
	c.Place = was.Place
	if err := s.requireQuery(ctx, &Dashboard{Charts: []Chart{was.Chart}}, Input{Charts: []Chart{c}}); err != nil {
		return nil, fail(action, err)
	}
	if err := s.checkTargets(ctx, Input{Charts: []Chart{c}}); err != nil {
		return nil, fail(action, err)
	}
	d, err := s.Store.UpdateChart(ctx, userID, req.Msg.DashboardId, c)
	if err != nil {
		return nil, fail(action, err)
	}
	out, err := s.present(ctx, d)
	if err != nil {
		return nil, fail("present dashboard", err)
	}
	return connect.NewResponse(&glintv1.UpdateDashboardChartResponse{Dashboard: out}), nil
}

func (s *Service) UpdateDashboardSettings(ctx context.Context, req *connect.Request[glintv1.UpdateDashboardSettingsRequest]) (*connect.Response[glintv1.UpdateDashboardSettingsResponse], error) {
	const action = "update dashboard settings"
	if req.Msg.Settings == nil {
		return nil, invalid("Send the settings to save.")
	}
	if err := CheckCacheMinutes(req.Msg.Settings.CacheMinutes); err != nil {
		return nil, err
	}
	if !validID(req.Msg.DashboardId) {
		return nil, fail(action, ErrNotFound)
	}
	d, err := s.Store.SetCacheMinutes(ctx, auth.CurrentUser(ctx).ID, req.Msg.DashboardId, req.Msg.Settings.CacheMinutes)
	if err != nil {
		return nil, fail(action, err)
	}
	out, err := s.present(ctx, d)
	if err != nil {
		return nil, fail("present dashboard", err)
	}
	return connect.NewResponse(&glintv1.UpdateDashboardSettingsResponse{Dashboard: out}), nil
}

func (s *Service) RenameDashboard(ctx context.Context, req *connect.Request[glintv1.RenameDashboardRequest]) (*connect.Response[glintv1.RenameDashboardResponse], error) {
	name, err := folders.CleanName(req.Msg.Name)
	if err != nil {
		return nil, err
	}
	if !validID(req.Msg.Id) {
		return nil, fail("rename dashboard", ErrNotFound)
	}
	d, err := s.Store.Rename(ctx, auth.CurrentUser(ctx).ID, req.Msg.Id, name)
	if err != nil {
		return nil, fail("rename dashboard", err)
	}
	out, err := s.present(ctx, d)
	if err != nil {
		return nil, fail("present dashboard", err)
	}
	return connect.NewResponse(&glintv1.RenameDashboardResponse{Dashboard: out}), nil
}

func (s *Service) MoveDashboard(ctx context.Context, req *connect.Request[glintv1.MoveDashboardRequest]) (*connect.Response[glintv1.MoveDashboardResponse], error) {
	if !validID(req.Msg.Id) {
		return nil, fail("move dashboard", ErrNotFound)
	}
	if !validID(req.Msg.FolderId) {
		return nil, fail("move dashboard", folders.ErrNotFound)
	}
	d, err := s.Store.Move(ctx, auth.CurrentUser(ctx).ID, req.Msg.Id, req.Msg.FolderId)
	if err != nil {
		return nil, fail("move dashboard", err)
	}
	out, err := s.present(ctx, d)
	if err != nil {
		return nil, fail("present dashboard", err)
	}
	return connect.NewResponse(&glintv1.MoveDashboardResponse{Dashboard: out}), nil
}

func (s *Service) DeleteDashboard(ctx context.Context, req *connect.Request[glintv1.DeleteDashboardRequest]) (*connect.Response[glintv1.DeleteDashboardResponse], error) {
	if !validID(req.Msg.Id) {
		return nil, fail("delete dashboard", ErrNotFound)
	}
	if err := s.Store.Delete(ctx, auth.CurrentUser(ctx).ID, req.Msg.Id); err != nil {
		return nil, fail("delete dashboard", err)
	}
	return connect.NewResponse(&glintv1.DeleteDashboardResponse{}), nil
}

func (s *Service) RunDashboardChart(ctx context.Context, req *connect.Request[glintv1.RunDashboardChartRequest]) (*connect.Response[glintv1.RunDashboardChartResponse], error) {
	_, result, ranAt, queryErr, err := s.run(ctx, "run dashboard chart", req.Msg)
	switch {
	case err != nil:
		return nil, err
	case queryErr != nil:
		return connect.NewResponse(&glintv1.RunDashboardChartResponse{Outcome: &glintv1.RunDashboardChartResponse_Error{Error: queryErr}}), nil
	}
	return connect.NewResponse(&glintv1.RunDashboardChartResponse{Outcome: &glintv1.RunDashboardChartResponse_Result{Result: result}, RanAt: timestamppb.New(ranAt)}), nil
}

// run runs one of a dashboard's charts, for someone who can open the dashboard.
// ranAt is when the result's query ran. Its error is ready to return from the API.
func (s *Service) run(ctx context.Context, action string, req *glintv1.RunDashboardChartRequest) (c OnDashboard, result *glintv1.QueryResult, ranAt time.Time, queryErr *glintv1.QueryError, err error) {
	if !validID(req.DashboardId) {
		return c, nil, ranAt, nil, fail(action, ErrNotFound)
	}
	if !validID(req.ChartId) {
		return c, nil, ranAt, nil, fail(action, ErrChartNotFound)
	}
	// This checks their access, every time, before any kept result.
	c, err = s.Store.Chart(ctx, auth.CurrentUser(ctx).ID, req.DashboardId, req.ChartId)
	if err != nil {
		return c, nil, ranAt, nil, fail(action, err)
	}
	if c.ConnectionID == "" {
		return c, nil, ranAt, nil, tell(connect.CodeFailedPrecondition, "This chart's database connection was deleted. Edit the dashboard to choose another.")
	}
	values, message := chartValues(c.Chart, c.DashboardFilters, req.Filters)
	if len(req.ChartFilters) > 0 {
		values, message = ownValues(c.Chart, req.ChartFilters)
	}
	if message != "" {
		return c, nil, ranAt, &glintv1.QueryError{Message: message}, nil
	}
	result, ranAt, queryErr, err = s.Runner.RunKept(audit.ForContent(ctx, c.Dashboard, c.Title), c.ConnectionID, c.SQL, values,
		connections.Keep{For: c.ID, Time: c.Keep, Refresh: req.Refresh})
	if err != nil {
		return c, nil, ranAt, nil, fail(action, err)
	}
	return c, result, ranAt, queryErr, nil
}

// ShowDashboardChart runs one of a dashboard's charts, for an AI app to draw.
func (s *Service) ShowDashboardChart(ctx context.Context, req *connect.Request[glintv1.ShowDashboardChartRequest]) (*connect.Response[glintv1.ShowDashboardChartResponse], error) {
	const action = "show dashboard chart"
	c, result, ranAt, queryErr, err := s.run(ctx, action, &glintv1.RunDashboardChartRequest{
		DashboardId: req.Msg.DashboardId, ChartId: req.Msg.ChartId, Filters: req.Msg.Filters, Refresh: req.Msg.Refresh,
	})
	switch {
	case err != nil:
		return nil, err
	case queryErr != nil:
		return connect.NewResponse(&glintv1.ShowDashboardChartResponse{Outcome: &glintv1.ShowDashboardChartResponse_Error{Error: queryErr}}), nil
	}
	link := s.BaseURL.JoinPath("dashboards", req.Msg.DashboardId)
	if values := (url.Values{}); len(req.Msg.Filters) > 0 {
		// The dashboard's filters are chosen on its own page, not on the chart's.
		for _, f := range req.Msg.Filters {
			charts.AddToAddress(values, f.FilterId, f.Value)
		}
		link.RawQuery = values.Encode()
	} else {
		link = link.JoinPath("charts", c.ID)
	}
	colors, err := s.Store.Colors(ctx)
	if err != nil {
		return nil, fail(action, err)
	}
	shown, err := charts.Shown(ctx, c.Title, c.Config, result, colors, link)
	if err != nil {
		return nil, fail(action, err)
	}
	return connect.NewResponse(&glintv1.ShowDashboardChartResponse{Outcome: &glintv1.ShowDashboardChartResponse_Chart{Chart: shown}, RanAt: timestamppb.New(ranAt)}), nil
}

func (s *Service) GetDashboardGrants(ctx context.Context, req *connect.Request[glintv1.GetDashboardGrantsRequest]) (*connect.Response[glintv1.GetDashboardGrantsResponse], error) {
	if !validID(req.Msg.DashboardId) {
		return nil, fail("get dashboard grants", ErrNotFound)
	}
	sharing, err := s.Store.Sharing(ctx, req.Msg.DashboardId)
	if err != nil {
		return nil, fail("get dashboard grants", err)
	}
	return connect.NewResponse(&glintv1.GetDashboardGrantsResponse{Sharing: folders.SharingToProto(sharing)}), nil
}

func (s *Service) SetDashboardGrants(ctx context.Context, req *connect.Request[glintv1.SetDashboardGrantsRequest]) (*connect.Response[glintv1.SetDashboardGrantsResponse], error) {
	if !validID(req.Msg.DashboardId) {
		return nil, fail("set dashboard grants", ErrNotFound)
	}
	list, err := folders.ItemGrantsFromProto(req.Msg.Grants)
	if err != nil {
		return nil, err
	}
	if err := s.Store.Share(ctx, req.Msg.DashboardId, list); err != nil {
		return nil, fail("set dashboard grants", err)
	}
	return connect.NewResponse(&glintv1.SetDashboardGrantsResponse{}), nil
}

func validID(id string) bool {
	return uuid.Validate(id) == nil
}

// CheckInput tidies and checks what a user wants to save, apart from whether
// the filters are in the SQL.
func CheckInput(in *glintv1.DashboardInput) (Input, error) {
	if in == nil {
		return Input{}, invalid("Send the dashboard to save.")
	}
	name, err := folders.CleanName(in.Name)
	if err != nil {
		return Input{}, err
	}
	description, err := charts.CleanDescription(in.Description)
	if err != nil {
		return Input{}, err
	}
	if len(in.Charts) > MaxCharts {
		return Input{}, invalid(fmt.Sprintf("A dashboard can hold at most %d charts.", MaxCharts))
	}
	out := Input{Name: name, Description: description}
	ids := map[string]bool{}
	for _, c := range in.Charts {
		chart, err := checkChart(c)
		if err != nil {
			return Input{}, err
		}
		if chart.ID != "" {
			if ids[chart.ID] {
				return Input{}, invalid("Two charts on the dashboard have the same id. Give a copy no id.")
			}
			ids[chart.ID] = true
		}
		for _, other := range out.Charts {
			if overlap(chart.Place, other.Place) {
				return Input{}, invalid(fmt.Sprintf("The charts “%s” and “%s” overlap on the grid. Move one of them.", other.Title, chart.Title))
			}
		}
		out.Charts = append(out.Charts, chart)
	}
	if out.Texts, err = checkTexts(in.Texts, out.Charts); err != nil {
		return Input{}, err
	}
	if out.Filters, err = readFilters(in.Filters, out.Charts); err != nil {
		return Input{}, err
	}
	return out, nil
}

var paddings = map[glintv1.TextPadding]string{
	glintv1.TextPadding_TEXT_PADDING_UNSPECIFIED: "none",
	glintv1.TextPadding_TEXT_PADDING_MEDIUM:      "medium",
	glintv1.TextPadding_TEXT_PADDING_EXTRA_LARGE: "extra_large",
}

func paddingToProto(stored string) glintv1.TextPadding {
	for padding, name := range paddings {
		if name == stored {
			return padding
		}
	}
	return glintv1.TextPadding_TEXT_PADDING_UNSPECIFIED
}

// checkTexts checks a dashboard's text, and that it doesn't cover a chart or
// other text.
func checkTexts(in []*glintv1.DashboardText, list []Chart) ([]Text, error) {
	if len(in) > MaxTexts {
		return nil, invalid(fmt.Sprintf("A dashboard can hold at most %d text sections.", MaxTexts))
	}
	var out []Text
	ids := map[string]bool{}
	for _, t := range in {
		const what = "A text section"
		if strings.TrimSpace(t.GetMarkdown()) == "" {
			return nil, invalid("A text section is empty. Write something in it, or leave it out.")
		}
		if utf8.RuneCountInString(t.Markdown) > MaxText {
			return nil, invalid(fmt.Sprintf("A text section can hold at most %d characters.", MaxText))
		}
		if t.Id != "" {
			if !validID(t.Id) {
				return nil, about(what, invalid("Its id isn't one Glint made. Give new text no id."))
			}
			if ids[t.Id] {
				return nil, invalid("Two text sections on the dashboard have the same id. Give a copy no id.")
			}
			ids[t.Id] = true
		}
		place, err := checkPlace(t.Place, MinTextHeight)
		if err != nil {
			return nil, about(what, err)
		}
		padding, ok := paddings[t.Padding]
		if !ok {
			return nil, about(what, invalid("Glint doesn't have that padding."))
		}
		for _, c := range list {
			if overlap(place, c.Place) {
				return nil, invalid(fmt.Sprintf("A text section and the chart “%s” overlap on the grid. Move one of them.", c.Title))
			}
		}
		for _, other := range out {
			if overlap(place, other.Place) {
				return nil, invalid("Two text sections overlap on the grid. Move one of them.")
			}
		}
		out = append(out, Text{ID: t.Id, Markdown: t.Markdown, Place: place, Padding: padding})
	}
	return out, nil
}

func checkChart(c *glintv1.DashboardChart) (Chart, error) {
	if c == nil {
		return Chart{}, invalid("Send each of the dashboard's charts.")
	}
	out, err := CheckChartContent(c)
	if err != nil {
		return Chart{}, err
	}
	if out.Place, err = checkPlace(c.Place, MinHeight); err != nil {
		return Chart{}, about(fmt.Sprintf("The chart “%s”", out.Title), err)
	}
	return out, nil
}

// CheckChartContent tidies and checks a chart without its place.
func CheckChartContent(c *glintv1.DashboardChart) (Chart, error) {
	title, err := folders.CleanName(c.Title)
	if err != nil {
		return Chart{}, about("A chart", err)
	}
	inChart := func(err error) error { return about(fmt.Sprintf("The chart “%s”", title), err) }
	if c.Id != "" && !validID(c.Id) {
		return Chart{}, inChart(invalid("Its id isn't one Glint made. Give a new chart no id."))
	}
	description, err := charts.CleanDescription(c.Description)
	if err != nil {
		return Chart{}, inChart(err)
	}
	if c.ConnectionId != "" && !validID(c.ConnectionId) {
		return Chart{}, fail("save dashboard", ErrNoConnection)
	}
	if err := charts.CheckSQL(c.Query); err != nil {
		return Chart{}, inChart(err)
	}
	if err := charts.CheckConfig(c.Config); err != nil {
		return Chart{}, inChart(err)
	}
	filters, err := charts.ReadFilters(c.Filters)
	if err != nil {
		return Chart{}, inChart(err)
	}
	return Chart{
		ID: c.Id, Title: title, Description: description, ConnectionID: c.ConnectionId, SQL: c.Query, Config: c.Config,
		Filters: filters,
	}, nil
}

// checkTargets refuses charts whose filters aren't in their SQL, as saving a
// chart does.
func (s *Service) checkTargets(ctx context.Context, in Input) error {
	for _, c := range in.Charts {
		err := charts.CheckTargets(ctx, s.Runner, c.ConnectionID, c.SQL, c.Filters)
		if errors.Is(err, charts.ErrNoConnection) {
			return ErrNoConnection
		}
		if err != nil {
			return about(fmt.Sprintf("The chart “%s”", c.Title), err)
		}
	}
	return nil
}

func checkPlace(p *glintv1.GridPlace, minHeight int32) (Place, error) {
	switch {
	case p == nil:
		return Place{}, invalid("Give it a place on the grid.")
	case p.Width < MinWidth || p.Width > Columns:
		return Place{}, invalid(fmt.Sprintf("Make it %d to %d boxes wide.", MinWidth, Columns))
	case p.Height < minHeight || p.Height > MaxHeight:
		return Place{}, invalid(fmt.Sprintf("Make it %d to %d boxes high.", minHeight, MaxHeight))
	case p.Column < 0 || p.Column+p.Width > Columns:
		return Place{}, invalid(fmt.Sprintf("Keep it inside the grid's %d columns.", Columns))
	case p.Row < 0 || p.Row > MaxRow:
		return Place{}, invalid("Move it higher on the dashboard.")
	}
	return Place{Column: p.Column, Row: p.Row, Width: p.Width, Height: p.Height}, nil
}

func overlap(a, b Place) bool {
	return a.Column < b.Column+b.Width && b.Column < a.Column+a.Width &&
		a.Row < b.Row+b.Height && b.Row < a.Row+a.Height
}

// about says which chart a problem is with, keeping the problem's code.
func about(what string, err error) error {
	var problem *connect.Error
	if !errors.As(err, &problem) {
		return err
	}
	return tell(problem.Code(), what+": "+problem.Message())
}

// fail turns an error into one that is safe to show. Unexpected errors are
// logged and replaced.
func fail(action string, err error) error {
	var already *connect.Error
	switch {
	case errors.As(err, &already):
		return already
	case errors.Is(err, ErrNotFound):
		return tell(connect.CodeNotFound, "This dashboard doesn't exist any more.")
	case errors.Is(err, ErrChartNotFound):
		return tell(connect.CodeNotFound, "This chart isn't on the dashboard any more. Open the dashboard again.")
	case errors.Is(err, folders.ErrNotFound):
		return tell(connect.CodeNotFound, "This folder doesn't exist any more.")
	case errors.Is(err, access.ErrAboveOwn), errors.Is(err, access.ErrBelowFolder),
		errors.Is(err, access.ErrItemLevel), errors.Is(err, access.ErrUnknownPrincipal):
		return folders.Fail(action, err)
	case errors.Is(err, ErrViewOnly):
		return tell(connect.CodePermissionDenied, "You can only view this dashboard. Ask whoever shared it with you for Editor access.")
	case errors.Is(err, ErrNeedsFolder):
		return tell(connect.CodePermissionDenied, "Moving or deleting a dashboard needs Editor access to its folder. It was only shared with you.")
	case errors.Is(err, folders.ErrDenied):
		return tell(connect.CodePermissionDenied, "You can only view this folder. Ask someone who manages it for Editor access.")
	case errors.Is(err, ErrConflict):
		return tell(connect.CodeAborted, "Someone else saved this dashboard since you opened it.")
	case errors.Is(err, ErrNoConnection):
		return tell(connect.CodeFailedPrecondition, "A chart's database connection doesn't exist any more. Choose another.")
	case errors.Is(err, ErrUnstorable):
		return invalid("Remove the null characters from the dashboard. Glint can't store them.")
	case errors.Is(err, context.Canceled):
		return tell(connect.CodeCanceled, "Cancelled.")
	}
	slog.Error("request failed", "action", action, "error", err)
	return tell(connect.CodeInternal, "Something went wrong in Glint. Try again.")
}

func tell(code connect.Code, message string) error {
	return connect.NewError(code, errors.New(message))
}

func invalid(message string) error {
	return tell(connect.CodeInvalidArgument, message)
}

// ListDashboardFilterValues lists the values a text filter on one of a saved
// dashboard's charts can offer, from its saved SQL. Viewing the dashboard is
// enough: it reads only columns the chart's filters name.
func (s *Service) ListDashboardFilterValues(ctx context.Context, req *connect.Request[glintv1.ListDashboardFilterValuesRequest]) (*connect.Response[glintv1.ListDashboardFilterValuesResponse], error) {
	if !validID(req.Msg.DashboardId) {
		return nil, fail("list dashboard filter values", ErrNotFound)
	}
	if !validID(req.Msg.ChartId) {
		return nil, fail("list dashboard filter values", ErrChartNotFound)
	}
	c, err := s.Store.Chart(ctx, auth.CurrentUser(ctx).ID, req.Msg.DashboardId, req.Msg.ChartId)
	if err != nil {
		return nil, fail("list dashboard filter values", err)
	}
	if c.ConnectionID == "" {
		return nil, tell(connect.CodeFailedPrecondition, "This chart's database connection was deleted. Edit the dashboard to choose another.")
	}
	if !charts.HasTarget(c.Filters, req.Msg.Target) {
		return nil, invalid("This chart doesn't have that filter any more. Open the dashboard again to see its filters.")
	}
	res, err := s.Runner.ListValues(audit.ForContent(ctx, c.Dashboard, c.Title), c.ConnectionID, c.SQL, req.Msg.Target)
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&glintv1.ListDashboardFilterValuesResponse{Values: res.Values, More: res.More, FromColumn: res.FromColumn}), nil
}
