package charts

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/url"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"connectrpc.com/connect"
	"github.com/google/uuid"
	"google.golang.org/protobuf/types/known/timestamppb"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/access"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/connections"
	"github.com/falsaffa/glint/backend/internal/folders"
)

const (
	// LatestConfigVersion is the newest chart config version this release
	// knows. It must match the website's, in website/src/charts/upgrade.ts.
	LatestConfigVersion = 1
	// MaxConfigSize is the most a chart config can take, in bytes of JSON.
	MaxConfigSize = 256 << 10
	// MaxSQLSize is the longest SQL a chart can have, in bytes.
	MaxSQLSize = 100_000
	// MaxDescriptionLength is the most characters a description can have.
	MaxDescriptionLength = 1000
)

// Service implements ChartService.
type Service struct {
	Store *Store
	// Runner checks filters against SQL and runs charts. Only running, showing,
	// or analyzing charts, and filters, need it.
	Runner Runner
	// BaseURL is the address people open Glint at, for links to charts.
	BaseURL *url.URL
	// Context goes to AI apps with the charts of their own SQL. Nil means
	// there's none.
	Context connections.Context
}

func toProto(c Chart) *glintv1.Chart {
	return &glintv1.Chart{
		Id: c.ID, FolderId: c.FolderID, Name: c.Name, Description: c.Description, ConnectionId: c.ConnectionID,
		Query: c.SQL, Config: c.Config, Version: c.Version,
		CreatedBy: c.CreatedBy, CreatedAt: timestamppb.New(c.CreatedAt),
		UpdatedBy: c.UpdatedBy, UpdatedAt: timestamppb.New(c.UpdatedAt),
		Filters: FiltersToProto(c.Filters),
	}
}

// present writes a chart for the API, with the caller's access to it. Viewers
// never get its SQL. Someone who has the chart only through its own grants
// doesn't learn its folder.
func (s *Service) present(ctx context.Context, c Chart) (*glintv1.Chart, error) {
	level, folder, err := s.Store.Levels(ctx, c)
	if err != nil {
		return nil, err
	}
	out := toProto(c)
	out.Access = level.ToProto()
	out.FolderAccess = folder.ToProto()
	if folder == access.None {
		out.FolderId = ""
	}
	if auth.CurrentUser(ctx).Role == auth.RoleViewer {
		out.Query = ""
	}
	if out.CanQuery, err = s.Store.CanQuery(ctx, c.ConnectionID); err != nil {
		return nil, err
	}
	return out, nil
}

// requireQuery refuses SQL written for a connection the user can't query.
// Saved SQL runs without it, but new or changed SQL needs it.
func (s *Service) requireQuery(ctx context.Context, connectionID string) error {
	if connectionID == "" {
		return nil
	}
	ok, err := s.Store.CanQuery(ctx, connectionID)
	if err != nil {
		return err
	}
	if !ok {
		return tell(connect.CodePermissionDenied, "You can't query this chart's database, so its SQL can't change. Ask an admin for Can query on it.")
	}
	return nil
}

func (s *Service) GetChart(ctx context.Context, req *connect.Request[glintv1.GetChartRequest]) (*connect.Response[glintv1.GetChartResponse], error) {
	if !validID(req.Msg.Id) {
		return nil, fail("get chart", ErrNotFound)
	}
	c, err := s.Store.Get(ctx, auth.CurrentUser(ctx).ID, req.Msg.Id)
	if err != nil {
		return nil, fail("get chart", err)
	}
	out, err := s.present(ctx, c)
	if err != nil {
		return nil, fail("present chart", err)
	}
	return connect.NewResponse(&glintv1.GetChartResponse{Chart: out}), nil
}

func (s *Service) ListCharts(ctx context.Context, req *connect.Request[glintv1.ListChartsRequest]) (*connect.Response[glintv1.ListChartsResponse], error) {
	if !validID(req.Msg.FolderId) {
		return nil, fail("list charts", folders.ErrNotFound)
	}
	contents, err := s.Store.List(ctx, auth.CurrentUser(ctx).ID, req.Msg.FolderId)
	if err != nil {
		return nil, fail("list charts", err)
	}
	res := &glintv1.ListChartsResponse{}
	res.Charts, res.Dashboards, res.Documents = ContentsToProto(contents)
	return connect.NewResponse(res), nil
}

// ContentsToProto writes what's in a folder for the API.
func ContentsToProto(c Contents) ([]*glintv1.ChartSummary, []*glintv1.DashboardSummary, []*glintv1.DocumentSummary) {
	var (
		list       []*glintv1.ChartSummary
		dashboards []*glintv1.DashboardSummary
		documents  []*glintv1.DocumentSummary
	)
	for _, c := range c.Charts {
		list = append(list, &glintv1.ChartSummary{
			Id: c.ID, FolderId: c.FolderID, Name: c.Name, Description: c.Description, Type: c.Type,
			UpdatedBy: c.UpdatedBy, UpdatedAt: timestamppb.New(c.UpdatedAt),
		})
	}
	for _, d := range c.Dashboards {
		dashboards = append(dashboards, &glintv1.DashboardSummary{
			Id: d.ID, FolderId: d.FolderID, Name: d.Name, Description: d.Description, ChartCount: d.ChartCount, TextCount: d.TextCount,
			UpdatedBy: d.UpdatedBy, UpdatedAt: timestamppb.New(d.UpdatedAt),
		})
	}
	for _, d := range c.Documents {
		documents = append(documents, &glintv1.DocumentSummary{
			Id: d.ID, FolderId: d.FolderID, Name: d.Name, Description: d.Description, ChartCount: d.ChartCount, ImageCount: d.ImageCount,
			UpdatedBy: d.UpdatedBy, UpdatedAt: timestamppb.New(d.UpdatedAt),
		})
	}
	return list, dashboards, documents
}

func (s *Service) CreateChart(ctx context.Context, req *connect.Request[glintv1.CreateChartRequest]) (*connect.Response[glintv1.CreateChartResponse], error) {
	in, err := checkInput(req.Msg.Input)
	if err != nil {
		return nil, err
	}
	if !validID(req.Msg.FolderId) {
		return nil, fail("create chart", folders.ErrNotFound)
	}
	if err := s.requireQuery(ctx, in.ConnectionID); err != nil {
		return nil, fail("create chart", err)
	}
	if err := s.checkTargets(ctx, in); err != nil {
		return nil, fail("create chart", err)
	}
	c, err := s.Store.Create(ctx, auth.CurrentUser(ctx).ID, req.Msg.FolderId, in)
	if err != nil {
		return nil, fail("create chart", err)
	}
	out, err := s.present(ctx, c)
	if err != nil {
		return nil, fail("present chart", err)
	}
	return connect.NewResponse(&glintv1.CreateChartResponse{Chart: out}), nil
}

func (s *Service) UpdateChart(ctx context.Context, req *connect.Request[glintv1.UpdateChartRequest]) (*connect.Response[glintv1.UpdateChartResponse], error) {
	in, err := checkInput(req.Msg.Input)
	if err != nil {
		return nil, err
	}
	if !validID(req.Msg.Id) {
		return nil, fail("update chart", ErrNotFound)
	}
	// Without Can query, the chart can change, but not its SQL or its database.
	old, err := s.Store.Get(ctx, auth.CurrentUser(ctx).ID, req.Msg.Id)
	if err != nil {
		return nil, fail("update chart", err)
	}
	if old.SQL != in.SQL || old.ConnectionID != in.ConnectionID {
		if err := s.requireQuery(ctx, in.ConnectionID); err != nil {
			return nil, fail("update chart", err)
		}
	}
	if err := s.checkTargets(ctx, in); err != nil {
		return nil, fail("update chart", err)
	}
	c, err := s.Store.Update(ctx, auth.CurrentUser(ctx).ID, req.Msg.Id, req.Msg.Version, in)
	if err != nil {
		return nil, fail("update chart", err)
	}
	out, err := s.present(ctx, c)
	if err != nil {
		return nil, fail("present chart", err)
	}
	return connect.NewResponse(&glintv1.UpdateChartResponse{Chart: out}), nil
}

func (s *Service) RenameChart(ctx context.Context, req *connect.Request[glintv1.RenameChartRequest]) (*connect.Response[glintv1.RenameChartResponse], error) {
	name, err := folders.CleanName(req.Msg.Name)
	if err != nil {
		return nil, err
	}
	if !validID(req.Msg.Id) {
		return nil, fail("rename chart", ErrNotFound)
	}
	c, err := s.Store.Rename(ctx, auth.CurrentUser(ctx).ID, req.Msg.Id, name)
	if err != nil {
		return nil, fail("rename chart", err)
	}
	out, err := s.present(ctx, c)
	if err != nil {
		return nil, fail("present chart", err)
	}
	return connect.NewResponse(&glintv1.RenameChartResponse{Chart: out}), nil
}

func (s *Service) MoveChart(ctx context.Context, req *connect.Request[glintv1.MoveChartRequest]) (*connect.Response[glintv1.MoveChartResponse], error) {
	if !validID(req.Msg.Id) {
		return nil, fail("move chart", ErrNotFound)
	}
	if !validID(req.Msg.FolderId) {
		return nil, fail("move chart", folders.ErrNotFound)
	}
	c, err := s.Store.Move(ctx, auth.CurrentUser(ctx).ID, req.Msg.Id, req.Msg.FolderId)
	if err != nil {
		return nil, fail("move chart", err)
	}
	out, err := s.present(ctx, c)
	if err != nil {
		return nil, fail("present chart", err)
	}
	return connect.NewResponse(&glintv1.MoveChartResponse{Chart: out}), nil
}

func (s *Service) DeleteChart(ctx context.Context, req *connect.Request[glintv1.DeleteChartRequest]) (*connect.Response[glintv1.DeleteChartResponse], error) {
	if !validID(req.Msg.Id) {
		return nil, fail("delete chart", ErrNotFound)
	}
	if err := s.Store.Delete(ctx, auth.CurrentUser(ctx).ID, req.Msg.Id); err != nil {
		return nil, fail("delete chart", err)
	}
	return connect.NewResponse(&glintv1.DeleteChartResponse{}), nil
}

func (s *Service) CountCharts(ctx context.Context, req *connect.Request[glintv1.CountChartsRequest]) (*connect.Response[glintv1.CountChartsResponse], error) {
	// It counts charts in every folder, so it's only for those who manage connections.
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	if !validID(req.Msg.ConnectionId) {
		return connect.NewResponse(&glintv1.CountChartsResponse{}), nil
	}
	n, err := s.Store.Count(ctx, req.Msg.ConnectionId)
	if err != nil {
		return nil, fail("count charts", err)
	}
	return connect.NewResponse(&glintv1.CountChartsResponse{Count: n}), nil
}

func (s *Service) GetChartGrants(ctx context.Context, req *connect.Request[glintv1.GetChartGrantsRequest]) (*connect.Response[glintv1.GetChartGrantsResponse], error) {
	if !validID(req.Msg.ChartId) {
		return nil, fail("get chart grants", ErrNotFound)
	}
	sharing, err := s.Store.Sharing(ctx, req.Msg.ChartId)
	if err != nil {
		return nil, fail("get chart grants", err)
	}
	return connect.NewResponse(&glintv1.GetChartGrantsResponse{Sharing: folders.SharingToProto(sharing)}), nil
}

func (s *Service) SetChartGrants(ctx context.Context, req *connect.Request[glintv1.SetChartGrantsRequest]) (*connect.Response[glintv1.SetChartGrantsResponse], error) {
	if !validID(req.Msg.ChartId) {
		return nil, fail("set chart grants", ErrNotFound)
	}
	list, err := folders.ItemGrantsFromProto(req.Msg.Grants)
	if err != nil {
		return nil, err
	}
	if err := s.Store.Share(ctx, req.Msg.ChartId, list); err != nil {
		return nil, fail("set chart grants", err)
	}
	return connect.NewResponse(&glintv1.SetChartGrantsResponse{}), nil
}

// GetChartColors is for anyone signed in, since everyone sees charts.
func (s *Service) GetChartColors(ctx context.Context, _ *connect.Request[glintv1.GetChartColorsRequest]) (*connect.Response[glintv1.GetChartColorsResponse], error) {
	colors, err := s.Store.Colors(ctx)
	if err != nil {
		return nil, fail("get chart colors", err)
	}
	return connect.NewResponse(&glintv1.GetChartColorsResponse{Colors: colors.ToProto()}), nil
}

func validID(id string) bool {
	return uuid.Validate(id) == nil
}

// checkInput tidies and checks what a user wants to save.
func checkInput(in *glintv1.ChartInput) (Input, error) {
	if in == nil {
		return Input{}, invalid("Send the chart to save.")
	}
	name, err := folders.CleanName(in.Name)
	if err != nil {
		return Input{}, err
	}
	description, err := CleanDescription(in.Description)
	if err != nil {
		return Input{}, err
	}
	if in.ConnectionId != "" && !validID(in.ConnectionId) {
		return Input{}, fail("save chart", ErrNoConnection)
	}
	if err := CheckSQL(in.Query); err != nil {
		return Input{}, err
	}
	if err := CheckConfig(in.Config); err != nil {
		return Input{}, err
	}
	filters, err := ReadFilters(in.Filters)
	if err != nil {
		return Input{}, err
	}
	return Input{
		Name: name, Description: description, ConnectionID: in.ConnectionId, SQL: in.Query, Config: in.Config,
		Filters: filters,
	}, nil
}

// CleanDescription tidies and checks a description.
func CleanDescription(description string) (string, error) {
	description = strings.TrimSpace(description)
	switch {
	case utf8.RuneCountInString(description) > MaxDescriptionLength:
		return "", invalid("Use a description of at most 1,000 characters.")
	case strings.ContainsFunc(description, func(r rune) bool { return unicode.IsControl(r) && r != '\n' && r != '\t' }):
		return "", invalid("Use a description without control characters.")
	}
	return description, nil
}

// CheckSQL checks that a chart has a query, SQL or a pipeline, and not too much of it.
func CheckSQL(sql string) error {
	switch {
	case strings.TrimSpace(sql) == "":
		return invalid("Write the chart's query before saving it.")
	case len(sql) > MaxSQLSize:
		return invalid("Use a query of at most 100 KB.")
	}
	return nil
}

// CheckConfig checks only the outline of a chart config: a JSON object, not
// too large, with a version this release knows. The website checks the rest.
func CheckConfig(config string) error {
	if len(config) > MaxConfigSize {
		return invalid("This chart's settings are too large to save. They can take at most 256 KB.")
	}
	var outline map[string]json.RawMessage
	if err := json.Unmarshal([]byte(config), &outline); err != nil || outline == nil {
		return invalid("The chart config must be a JSON object.")
	}
	version, err := strconv.Atoi(string(outline["version"]))
	switch {
	case err != nil || version < 1:
		return invalid("The chart config needs a version, such as \"version\": 1.")
	case version > LatestConfigVersion:
		// Only happens after going back to an older release, which mustn't
		// damage a chart that a newer one saved.
		return tell(connect.CodeFailedPrecondition, "This chart was made with a newer release of Glint, so this one can't save it.")
	}
	return nil
}

// fail turns an error into one that is safe to show. Unexpected errors are
// logged and replaced.
func fail(action string, err error) error {
	var already *connect.Error
	switch {
	case errors.As(err, &already):
		return already
	case errors.Is(err, ErrNotFound):
		return tell(connect.CodeNotFound, "This chart doesn't exist any more.")
	case errors.Is(err, folders.ErrNotFound):
		return tell(connect.CodeNotFound, "This folder doesn't exist any more.")
	case errors.Is(err, access.ErrAboveOwn), errors.Is(err, access.ErrBelowFolder),
		errors.Is(err, access.ErrItemLevel), errors.Is(err, access.ErrUnknownPrincipal):
		return folders.Fail(action, err)
	case errors.Is(err, ErrViewOnly):
		return tell(connect.CodePermissionDenied, "You can only view this chart. Ask whoever shared it with you for Editor access.")
	case errors.Is(err, ErrNeedsFolder):
		return tell(connect.CodePermissionDenied, "Moving or deleting a chart needs Editor access to its folder. It was only shared with you.")
	case errors.Is(err, folders.ErrDenied):
		return tell(connect.CodePermissionDenied, "You can only view this folder. Ask someone who manages it for Editor access.")
	case errors.Is(err, ErrConflict):
		return tell(connect.CodeAborted, "Someone else saved this chart since you opened it.")
	case errors.Is(err, ErrNoConnection):
		return tell(connect.CodeFailedPrecondition, "This database connection doesn't exist any more. Choose another.")
	case errors.Is(err, ErrUnstorable):
		return invalid("Remove the null characters from the chart. Glint can't store them.")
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
