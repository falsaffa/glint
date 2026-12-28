package access_test

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/png"
	"net/url"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"
	"github.com/google/uuid"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/gen/glint/v1/glintv1connect"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/charts"
	"github.com/falsaffa/glint/backend/internal/connections"
	"github.com/falsaffa/glint/backend/internal/content"
	"github.com/falsaffa/glint/backend/internal/dashboards"
	"github.com/falsaffa/glint/backend/internal/database"
	"github.com/falsaffa/glint/backend/internal/documents"
	"github.com/falsaffa/glint/backend/internal/filters"
	"github.com/falsaffa/glint/backend/internal/folders"
	"github.com/falsaffa/glint/backend/internal/images"
	"github.com/falsaffa/glint/backend/internal/images/imagestest"
	"github.com/falsaffa/glint/backend/internal/search"
	"github.com/falsaffa/glint/backend/internal/testdb"
	"github.com/falsaffa/glint/backend/migrations"
)

// runner fails the test if a query runs before access is granted.
type runner struct {
	t       *testing.T
	granted *bool
}

func (r runner) ListValues(context.Context, string, string, string) (*glintv1.ListFilterValuesResponse, error) {
	if !*r.granted {
		r.t.Error("listed a column's values for someone with no access")
		return nil, errors.New("refused")
	}
	return &glintv1.ListFilterValuesResponse{}, nil
}

func (r runner) FindTargets(_ context.Context, _, sql string) (filters.Result, error) {
	return filters.Find(filters.Postgres, sql, nil), nil
}

func (r runner) Run(context.Context, string, string, []*glintv1.FilterValue) (*glintv1.QueryResult, *glintv1.QueryError, error) {
	if !*r.granted {
		r.t.Error("ran a query for someone with no access")
		return nil, nil, errors.New("refused")
	}
	return &glintv1.QueryResult{}, nil, nil
}

func (r runner) RunKept(ctx context.Context, connectionID, sql string, values []*glintv1.FilterValue, _ connections.Keep) (*glintv1.QueryResult, time.Time, *glintv1.QueryError, error) {
	result, queryErr, err := r.Run(ctx, connectionID, sql, values)
	return result, time.Now(), queryErr, err
}

// methods lists a service interface's methods, so a new one can't be forgotten here.
func methods[T any]() []string {
	var out []string
	typ := reflect.TypeFor[T]()
	for i := range typ.NumMethod() {
		out = append(out, typ.Method(i).Name)
	}
	return out
}

// Every method on folders, charts, dashboards, and documents is refused to a user with no
// access to what it names. Adding a method fails this test until it's listed.
func TestEveryMethodChecksAccess(t *testing.T) {
	ctx := t.Context()
	pool, err := database.Open(ctx, testdb.New(t), "")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if _, err := database.Migrate(ctx, pool, migrations.FS); err != nil {
		t.Fatal(err)
	}
	store := auth.NewStore(pool)
	as := func(subject string, role auth.Role) context.Context {
		identity := auth.Identity{Issuer: "test", Subject: subject, Email: subject + "@example.com", Name: subject}
		if _, err := store.AddUser(ctx, identity, role); err != nil {
			t.Fatal(err)
		}
		token, err := store.SignIn(ctx, identity)
		if err != nil {
			t.Fatal(err)
		}
		user, err := store.UserByToken(ctx, token)
		if err != nil {
			t.Fatal(err)
		}
		return auth.WithUser(ctx, user)
	}
	ada := as("ada", auth.RoleAdmin)
	// Ben is an Editor with no grants: he has his own My Folder and nothing else.
	ben := as("ben", auth.RoleEditor)

	f := &folders.Service{Store: folders.NewStore(pool)}
	granted := false
	address, _ := url.Parse("https://glint.example")
	c := &charts.Service{Store: charts.NewStore(pool, nil), Runner: runner{t, &granted}, BaseURL: address}
	d := &dashboards.Service{Store: dashboards.NewStore(pool, nil), Runner: runner{t, &granted}, BaseURL: address}
	doc := &documents.Service{Store: documents.NewStore(pool, nil), Runner: runner{t, &granted}}
	doc.Images = images.New(pool, imagestest.Bucket(t), func(context.Context) (bool, error) { return true, nil })
	var picture bytes.Buffer
	if err := png.Encode(&picture, image.NewGray(image.Rect(0, 0, 1, 1))); err != nil {
		t.Fatal(err)
	}
	all := &content.Service{Folders: f.Store, Charts: c.Store}
	find := &search.Service{Store: search.NewStore(pool)}

	created, err := f.CreateFolder(ada, connect.NewRequest(&glintv1.CreateFolderRequest{Name: "Finance"}))
	if err != nil {
		t.Fatal(err)
	}
	finance := created.Msg.Folder.Id
	inner, err := f.CreateFolder(ada, connect.NewRequest(&glintv1.CreateFolderRequest{ParentId: finance, Name: "Inner"}))
	if err != nil {
		t.Fatal(err)
	}
	chartInput := &glintv1.ChartInput{
		Name:   "Revenue",
		Query:  "SELECT 1 AS x, 2 AS y",
		Config: `{"version": 1, "type": "series", "x": {"column": "x"}, "series": [{"column": "y"}]}`,
	}
	madeChart, err := c.CreateChart(ada, connect.NewRequest(&glintv1.CreateChartRequest{FolderId: finance, Input: chartInput}))
	if err != nil {
		t.Fatal(err)
	}
	chart := madeChart.Msg.Chart
	dashboardInput := &glintv1.DashboardInput{Name: "Overview", Charts: []*glintv1.DashboardChart{{
		Title: "Sales", Query: "SELECT 1", Config: `{"version": 1, "type": "pie", "slices": {"column": "city"}, "value": {"column": "total"}}`,
		Place: &glintv1.GridPlace{Column: 0, Row: 0, Width: 8, Height: 6},
	}}}
	madeDashboard, err := d.CreateDashboard(ada, connect.NewRequest(&glintv1.CreateDashboardRequest{FolderId: finance, Input: dashboardInput}))
	if err != nil {
		t.Fatal(err)
	}
	dashboard := madeDashboard.Msg.Dashboard
	documentInput := &glintv1.DocumentInput{Name: "Why refunds rose", Tags: []string{"layoffs"}, Blocks: []*glintv1.DocumentBlock{
		{Content: &glintv1.DocumentBlock_Text{Text: &glintv1.DocumentText{Markdown: "They rose on **December 14**."}}},
		{Content: &glintv1.DocumentBlock_Row{Row: &glintv1.FigureRow{Height: 360, Split: 6, Figures: []*glintv1.Figure{{
			Content: &glintv1.Figure_Chart{Chart: &glintv1.DocumentChart{Title: "Refunds", Query: "SELECT 1", Config: dashboardInput.Charts[0].Config}},
		}}}}},
	}}
	madeDocument, err := doc.CreateDocument(ada, connect.NewRequest(&glintv1.CreateDocumentRequest{FolderId: finance, Input: documentInput}))
	if err != nil {
		t.Fatal(err)
	}
	document := madeDocument.Msg.Document

	// Somewhere Ben could otherwise put things, to tell a refusal from a bad request.
	list, err := f.ListFolders(ben, connect.NewRequest(&glintv1.ListFoldersRequest{}))
	if err != nil || len(list.Msg.Folders) != 1 {
		t.Fatalf("Ben sees %v, %v", list, err)
	}
	mine := list.Msg.Folders[0].Id

	// Ben as Admin of Finance, which his own call to SetFolderGrants keeps.
	bensGrant := []*glintv1.FolderGrant{{
		Principal: &glintv1.Principal{Who: &glintv1.Principal_UserId{UserId: auth.CurrentUser(ben).ID}},
		Level:     glintv1.FolderAccess_FOLDER_ACCESS_ADMIN,
	}}
	bensChartGrant := []*glintv1.FolderGrant{{
		Principal: bensGrant[0].Principal,
		Level:     glintv1.FolderAccess_FOLDER_ACCESS_EDITOR,
	}}
	refused := func(err error) bool {
		code := connect.CodeOf(err)
		return err != nil && (code == connect.CodeNotFound || code == connect.CodePermissionDenied)
	}
	// These name nothing, so they answer anyone, with only what they may see.
	open := map[string]func(){
		"ListFolders": func() {
			res, err := f.ListFolders(ben, connect.NewRequest(&glintv1.ListFoldersRequest{}))
			if err != nil || slices.ContainsFunc(res.Msg.Folders, func(x *glintv1.Folder) bool { return x.Id == finance }) {
				t.Errorf("ListFolders: %v, %v", res, err)
			}
		},
		// Each user's own Shared with me.
		"ListShared": func() {
			res, err := f.ListShared(ben, connect.NewRequest(&glintv1.ListSharedRequest{}))
			if err != nil || len(res.Msg.Items) != 0 {
				t.Errorf("ListShared: %v, %v", res, err)
			}
		},
		// For finding people to share one's own folders with.
		"SearchPrincipals": func() {},
		// Everyone who sees charts needs their colors.
		"GetChartColors": func() {
			if _, err := c.GetChartColors(ben, connect.NewRequest(&glintv1.GetChartColorsRequest{})); err != nil {
				t.Errorf("GetChartColors: %v", err)
			}
		},
	}
	open["Search"] = func() {
		res, err := find.Search(ben, connect.NewRequest(&glintv1.SearchRequest{Query: "Finance"}))
		if err != nil || len(res.Msg.Results) != 0 || res.Msg.Total != 0 {
			t.Errorf("Search: %v, %v", res, err)
		}
	}
	open["ListCreators"] = func() {
		res, err := find.ListCreators(ben, connect.NewRequest(&glintv1.ListCreatorsRequest{}))
		if err != nil || slices.ContainsFunc(res.Msg.Creators, func(x *glintv1.Creator) bool { return x.UserId == auth.CurrentUser(ada).ID }) {
			t.Errorf("ListCreators: %v, %v", res, err)
		}
	}
	// A tag can say what a document is about, so one Ben can't open lends him none.
	open["ListTags"] = func() {
		res, err := find.ListTags(ben, connect.NewRequest(&glintv1.ListTagsRequest{}))
		if err != nil || len(res.Msg.Tags) != 0 {
			t.Errorf("ListTags: %v, %v", res, err)
		}
		found, err := find.Search(ben, connect.NewRequest(&glintv1.SearchRequest{Tags: []string{"layoffs"}}))
		if err != nil || len(found.Msg.Results) != 0 {
			t.Errorf("Search by tag: %v, %v", found, err)
		}
	}
	open["ListRecentlyOpened"] = func() {
		res, err := find.ListRecentlyOpened(ben, connect.NewRequest(&glintv1.ListRecentlyOpenedRequest{}))
		if err != nil || len(res.Msg.Results) != 0 {
			t.Errorf("ListRecentlyOpened: %v, %v", res, err)
		}
	}
	calls := map[string]func() error{
		"RecordOpened": func() error {
			_, err := find.RecordOpened(ben, connect.NewRequest(&glintv1.RecordOpenedRequest{Kind: glintv1.SearchKind_SEARCH_KIND_CHART, Id: chart.Id}))
			return err
		},

		// Folders.
		"CreateFolder": func() error {
			_, err := f.CreateFolder(ben, connect.NewRequest(&glintv1.CreateFolderRequest{ParentId: finance, Name: "Mine"}))
			return err
		},
		"RenameFolder": func() error {
			_, err := f.RenameFolder(ben, connect.NewRequest(&glintv1.RenameFolderRequest{Id: finance, Name: "Mine"}))
			return err
		},
		"MoveFolder": func() error {
			_, err := f.MoveFolder(ben, connect.NewRequest(&glintv1.MoveFolderRequest{Id: inner.Msg.Folder.Id, ParentId: mine}))
			return err
		},
		"DeleteFolder": func() error {
			_, err := f.DeleteFolder(ben, connect.NewRequest(&glintv1.DeleteFolderRequest{Id: inner.Msg.Folder.Id}))
			return err
		},
		"GetFolderGrants": func() error {
			_, err := f.GetFolderGrants(ben, connect.NewRequest(&glintv1.GetFolderGrantsRequest{FolderId: finance}))
			return err
		},
		"SetFolderGrants": func() error {
			_, err := f.SetFolderGrants(ben, connect.NewRequest(&glintv1.SetFolderGrantsRequest{FolderId: finance, Grants: bensGrant}))
			return err
		},
		"PreviewMove": func() error {
			_, err := f.PreviewMove(ben, connect.NewRequest(&glintv1.PreviewMoveRequest{FromFolderId: mine, ToFolderId: finance}))
			return err
		},

		// Charts.
		"GetChart": func() error {
			_, err := c.GetChart(ben, connect.NewRequest(&glintv1.GetChartRequest{Id: chart.Id}))
			return err
		},
		"ListCharts": func() error {
			_, err := c.ListCharts(ben, connect.NewRequest(&glintv1.ListChartsRequest{FolderId: finance}))
			return err
		},
		"CreateChart": func() error {
			_, err := c.CreateChart(ben, connect.NewRequest(&glintv1.CreateChartRequest{FolderId: finance, Input: chartInput}))
			return err
		},
		"UpdateChart": func() error {
			_, err := c.UpdateChart(ben, connect.NewRequest(&glintv1.UpdateChartRequest{Id: chart.Id, Version: chart.Version, Input: chartInput}))
			return err
		},
		"RenameChart": func() error {
			_, err := c.RenameChart(ben, connect.NewRequest(&glintv1.RenameChartRequest{Id: chart.Id, Name: "Mine"}))
			return err
		},
		"MoveChart": func() error {
			_, err := c.MoveChart(ben, connect.NewRequest(&glintv1.MoveChartRequest{Id: chart.Id, FolderId: mine}))
			return err
		},
		"DeleteChart": func() error {
			_, err := c.DeleteChart(ben, connect.NewRequest(&glintv1.DeleteChartRequest{Id: chart.Id}))
			return err
		},
		"GetChartGrants": func() error {
			_, err := c.GetChartGrants(ben, connect.NewRequest(&glintv1.GetChartGrantsRequest{ChartId: chart.Id}))
			return err
		},
		"SetChartGrants": func() error {
			_, err := c.SetChartGrants(ben, connect.NewRequest(&glintv1.SetChartGrantsRequest{ChartId: chart.Id, Grants: bensChartGrant}))
			return err
		},
		"CountCharts": func() error {
			_, err := c.CountCharts(ben, connect.NewRequest(&glintv1.CountChartsRequest{ConnectionId: chart.Id}))
			return err
		},
		"AnalyzeChart": func() error {
			_, err := c.AnalyzeChart(ben, connect.NewRequest(&glintv1.AnalyzeChartRequest{ChartId: chart.Id}))
			return err
		},
		"RunChart": func() error {
			_, err := c.RunChart(ben, connect.NewRequest(&glintv1.RunChartRequest{ChartId: chart.Id}))
			return err
		},
		"ShowChart": func() error {
			_, err := c.ShowChart(ben, connect.NewRequest(&glintv1.ShowChartRequest{ChartId: chart.Id}))
			return err
		},
		"ShowNewChart": func() error {
			_, err := c.ShowNewChart(ben, connect.NewRequest(&glintv1.ShowNewChartRequest{
				Name: "Mine", ConnectionId: uuid.NewString(), Query: chartInput.Query, Config: chartInput.Config,
			}))
			return err
		},
		// The tests in charts have one that was shown to someone else.
		"GetShownChart": func() error {
			_, err := c.GetShownChart(ben, connect.NewRequest(&glintv1.GetShownChartRequest{Id: uuid.NewString()}))
			return err
		},

		"ListChartFilterValues": func() error {
			_, err := c.ListChartFilterValues(ben, connect.NewRequest(&glintv1.ListChartFilterValuesRequest{ChartId: chart.Id, Target: "x"}))
			return err
		},

		// Dashboards.
		"GetDashboard": func() error {
			_, err := d.GetDashboard(ben, connect.NewRequest(&glintv1.GetDashboardRequest{Id: dashboard.Id}))
			return err
		},
		"CreateDashboard": func() error {
			_, err := d.CreateDashboard(ben, connect.NewRequest(&glintv1.CreateDashboardRequest{FolderId: finance, Input: dashboardInput}))
			return err
		},
		"UpdateDashboard": func() error {
			_, err := d.UpdateDashboard(ben, connect.NewRequest(&glintv1.UpdateDashboardRequest{Id: dashboard.Id, Version: dashboard.Version, Input: dashboardInput}))
			return err
		},
		"UpdateDashboardChart": func() error {
			_, err := d.UpdateDashboardChart(ben, connect.NewRequest(&glintv1.UpdateDashboardChartRequest{DashboardId: dashboard.Id, Chart: dashboard.Charts[0]}))
			return err
		},
		"UpdateDashboardSettings": func() error {
			_, err := d.UpdateDashboardSettings(ben, connect.NewRequest(&glintv1.UpdateDashboardSettingsRequest{DashboardId: dashboard.Id, Settings: &glintv1.DashboardSettings{}}))
			return err
		},
		"RenameDashboard": func() error {
			_, err := d.RenameDashboard(ben, connect.NewRequest(&glintv1.RenameDashboardRequest{Id: dashboard.Id, Name: "Mine"}))
			return err
		},
		"MoveDashboard": func() error {
			_, err := d.MoveDashboard(ben, connect.NewRequest(&glintv1.MoveDashboardRequest{Id: dashboard.Id, FolderId: mine}))
			return err
		},
		"DeleteDashboard": func() error {
			_, err := d.DeleteDashboard(ben, connect.NewRequest(&glintv1.DeleteDashboardRequest{Id: dashboard.Id}))
			return err
		},
		"GetDashboardGrants": func() error {
			_, err := d.GetDashboardGrants(ben, connect.NewRequest(&glintv1.GetDashboardGrantsRequest{DashboardId: dashboard.Id}))
			return err
		},
		"SetDashboardGrants": func() error {
			_, err := d.SetDashboardGrants(ben, connect.NewRequest(&glintv1.SetDashboardGrantsRequest{DashboardId: dashboard.Id, Grants: bensChartGrant}))
			return err
		},
		"ListDashboardFilterValues": func() error {
			_, err := d.ListDashboardFilterValues(ben, connect.NewRequest(&glintv1.ListDashboardFilterValuesRequest{DashboardId: dashboard.Id, ChartId: dashboard.Charts[0].Id, Target: "x"}))
			return err
		},
		"ShowDashboardChart": func() error {
			_, err := d.ShowDashboardChart(ben, connect.NewRequest(&glintv1.ShowDashboardChartRequest{DashboardId: dashboard.Id, ChartId: dashboard.Charts[0].Id}))
			return err
		},
		"RunDashboardChart": func() error {
			_, err := d.RunDashboardChart(ben, connect.NewRequest(&glintv1.RunDashboardChartRequest{DashboardId: dashboard.Id, ChartId: dashboard.Charts[0].Id}))
			return err
		},

		// Documents.
		"GetDocument": func() error {
			_, err := doc.GetDocument(ben, connect.NewRequest(&glintv1.GetDocumentRequest{Id: document.Id}))
			return err
		},
		"CreateDocument": func() error {
			_, err := doc.CreateDocument(ben, connect.NewRequest(&glintv1.CreateDocumentRequest{FolderId: finance, Input: documentInput}))
			return err
		},
		"UpdateDocument": func() error {
			_, err := doc.UpdateDocument(ben, connect.NewRequest(&glintv1.UpdateDocumentRequest{Id: document.Id, Version: document.Version, Input: documentInput, Overwrite: true}))
			return err
		},
		"RenameDocument": func() error {
			_, err := doc.RenameDocument(ben, connect.NewRequest(&glintv1.RenameDocumentRequest{Id: document.Id, Name: "Mine"}))
			return err
		},
		"MoveDocument": func() error {
			_, err := doc.MoveDocument(ben, connect.NewRequest(&glintv1.MoveDocumentRequest{Id: document.Id, FolderId: mine}))
			return err
		},
		"DeleteDocument": func() error {
			_, err := doc.DeleteDocument(ben, connect.NewRequest(&glintv1.DeleteDocumentRequest{Id: document.Id}))
			return err
		},
		"GetDocumentGrants": func() error {
			_, err := doc.GetDocumentGrants(ben, connect.NewRequest(&glintv1.GetDocumentGrantsRequest{DocumentId: document.Id}))
			return err
		},
		"SetDocumentGrants": func() error {
			_, err := doc.SetDocumentGrants(ben, connect.NewRequest(&glintv1.SetDocumentGrantsRequest{DocumentId: document.Id, Grants: bensChartGrant}))
			return err
		},
		"RunDocumentChart": func() error {
			_, err := doc.RunDocumentChart(ben, connect.NewRequest(&glintv1.RunDocumentChartRequest{DocumentId: document.Id, ChartId: document.Blocks[1].GetRow().Figures[0].GetChart().Id}))
			return err
		},
		"StartDocumentImage": func() error {
			_, err := doc.StartDocumentImage(ben, connect.NewRequest(&glintv1.StartDocumentImageRequest{DocumentId: document.Id, FileName: "a.png"}))
			return err
		},
		"FinishDocumentImage": func() error {
			// Ada's upload, until Ben can start one of his own.
			uploader := ada
			if granted {
				uploader = ben
			}
			start, err := doc.StartDocumentImage(uploader, connect.NewRequest(&glintv1.StartDocumentImageRequest{DocumentId: document.Id, FileName: "a.png"}))
			if err != nil {
				return err
			}
			// Nothing was sent, so with access it says so, which isn't a refusal.
			_, err = doc.FinishDocumentImage(ben, connect.NewRequest(&glintv1.FinishDocumentImageRequest{DocumentId: document.Id, ImageId: start.Msg.ImageId}))
			return err
		},
		"UploadDocumentImage": func() error {
			_, err := doc.UploadDocumentImage(ben, connect.NewRequest(&glintv1.UploadDocumentImageRequest{DocumentId: document.Id, FileName: "a.png", Data: picture.Bytes()}))
			return err
		},
		"ShowDocumentChart": func() error {
			_, err := doc.ShowDocumentChart(ben, connect.NewRequest(&glintv1.ShowDocumentChartRequest{DocumentId: document.Id, ChartId: document.Blocks[1].GetRow().Figures[0].GetChart().Id}))
			return err
		},

		// Content, for the Admin role whatever folders grant.
		"ListContentFolders": func() error {
			_, err := all.ListContentFolders(ben, connect.NewRequest(&glintv1.ListContentFoldersRequest{}))
			return err
		},
		"ListContentItems": func() error {
			_, err := all.ListContentItems(ben, connect.NewRequest(&glintv1.ListContentItemsRequest{FolderId: finance}))
			return err
		},
		"GetContentGrants": func() error {
			_, err := all.GetContentGrants(ben, connect.NewRequest(&glintv1.GetContentGrantsRequest{FolderId: finance}))
			return err
		},
		"SetContentGrants": func() error {
			_, err := all.SetContentGrants(ben, connect.NewRequest(&glintv1.SetContentGrantsRequest{FolderId: finance, Grants: bensGrant}))
			return err
		},
	}

	var names []string
	names = append(names, methods[glintv1connect.FolderServiceHandler]()...)
	names = append(names, methods[glintv1connect.ChartServiceHandler]()...)
	names = append(names, methods[glintv1connect.DashboardServiceHandler]()...)
	names = append(names, methods[glintv1connect.DocumentServiceHandler]()...)
	names = append(names, methods[glintv1connect.ContentServiceHandler]()...)
	names = append(names, methods[glintv1connect.SearchServiceHandler]()...)
	for _, name := range names {
		if check, ok := open[name]; ok {
			check()
			continue
		}
		call, ok := calls[name]
		if !ok {
			t.Errorf("%s isn't checked here: add it, calling it on something Ben can't reach", name)
			continue
		}
		if err := call(); !refused(err) {
			t.Errorf("%s: got %v, want a refusal", name, err)
		}
	}

	// Granted Admin, Ben gets past every check, so each call above was refused
	// for want of access, not for being a bad request. Deleting goes last.
	if _, err := f.SetFolderGrants(ada, connect.NewRequest(&glintv1.SetFolderGrantsRequest{FolderId: finance, Grants: bensGrant})); err != nil {
		t.Fatal(err)
	}
	granted = true
	// These are for the Admin role, which no folder grant gives.
	roleOnly := []string{"CountCharts", "ListContentFolders", "ListContentItems", "GetContentGrants", "SetContentGrants"}
	// Can query on a database, and links from an AI app, are apart from folders.
	roleOnly = append(roleOnly, "ShowNewChart", "GetShownChart")
	slices.SortStableFunc(names, func(a, b string) int {
		return boolInt(strings.HasPrefix(a, "Delete")) - boolInt(strings.HasPrefix(b, "Delete"))
	})
	for _, name := range names {
		if call, ok := calls[name]; ok && !slices.Contains(roleOnly, name) {
			if err := call(); refused(err) {
				t.Errorf("%s with access: %v", name, err)
			}
		}
	}
}

func boolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}
