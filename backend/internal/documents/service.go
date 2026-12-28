package documents

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/url"

	"connectrpc.com/connect"
	"github.com/google/uuid"
	"google.golang.org/protobuf/types/known/timestamppb"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/access"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/charts"
	"github.com/falsaffa/glint/backend/internal/folders"
	"github.com/falsaffa/glint/backend/internal/images"
)

// Runner finds the conditions a chart's filters name in its SQL, and runs
// it on the chart's database. connections.Service is one.
type Runner interface {
	charts.TargetFinder
	Run(ctx context.Context, connectionID, sql string, values []*glintv1.FilterValue) (*glintv1.QueryResult, *glintv1.QueryError, error)
}

// Service implements DocumentService.
type Service struct {
	Store  *Store
	Runner Runner
	// BaseURL is where Glint is, for links to a document from an AI app.
	BaseURL *url.URL
	// Images are the pictures in documents. Without a bucket, documents have none.
	Images *images.Images
}

// MaxUpload is the largest image an AI app can send with UploadDocumentImage,
// in its request. The website sends any size, to the bucket or through Glint.
const MaxUpload = 24 << 20

// MaxRequestBytes is how large a request to DocumentService can be: an image
// of MaxUpload, in base64 in JSON from an AI app, and the rest.
const MaxRequestBytes = MaxUpload*4/3 + 1<<20

var linkKindsToProto = map[string]glintv1.LinkKind{
	LinkChart:     glintv1.LinkKind_LINK_KIND_CHART,
	LinkDashboard: glintv1.LinkKind_LINK_KIND_DASHBOARD,
	LinkDocument:  glintv1.LinkKind_LINK_KIND_DOCUMENT,
}

var targetStates = map[string]glintv1.LinkState{
	TargetOpen:     glintv1.LinkState_LINK_STATE_OPEN,
	TargetNoAccess: glintv1.LinkState_LINK_STATE_NO_ACCESS,
	TargetDeleted:  glintv1.LinkState_LINK_STATE_DELETED,
}

func toProto(d Document, targets map[string]Target) *glintv1.Document {
	out := &glintv1.Document{
		Id: d.ID, FolderId: d.FolderID, Name: d.Name, Description: d.Description, Tags: d.Tags, Version: d.Version,
		CreatedBy: d.CreatedBy, CreatedWith: d.CreatedWith, CreatedAt: timestamppb.New(d.CreatedAt),
		UpdatedBy: d.UpdatedBy, UpdatedAt: timestamppb.New(d.UpdatedAt),
	}
	out.Blocks = BlocksToProto(d.Blocks, targets)
	return out
}

// BlocksToProto writes a document's body for the API, without whether the
// caller can query its charts. targets are what they may see of each link
// card's item, from Targets.
func BlocksToProto(blocks []Block, targets map[string]Target) []*glintv1.DocumentBlock {
	var out []*glintv1.DocumentBlock
	for _, b := range blocks {
		block := &glintv1.DocumentBlock{Id: b.ID}
		switch b.Kind {
		case TextBlock:
			block.Content = &glintv1.DocumentBlock_Text{Text: &glintv1.DocumentText{Markdown: b.Markdown}}
		case TableBlock:
			block.Content = &glintv1.DocumentBlock_Table{Table: tableToProto(b.Table)}
		case LinkBlock:
			t := targets[b.ID]
			block.Content = &glintv1.DocumentBlock_Link{Link: &glintv1.LinkCard{
				Kind: linkKindsToProto[b.Link.Kind], TargetId: b.Link.TargetID, Caption: b.Link.Caption,
				Target: &glintv1.LinkTarget{
					State: targetStates[t.State], Name: t.Name, Description: t.Description, FolderName: t.FolderName, ChartType: t.ChartType,
					Config: t.Config, Filters: charts.FiltersToProto(t.Filters), ConnectionId: t.ConnectionID,
				},
			}}
			// Values can say what a chart is about, so only those who can open it see them.
			if t.State == TargetOpen {
				block.GetLink().FixedValues = FixedToProto(b.Link.FixedValues)
			}
		case RowBlock:
			row := &glintv1.FigureRow{Height: b.Row.Height, Split: b.Row.Split, Wide: b.Row.Wide}
			for _, f := range b.Row.Figures {
				switch {
				case f.Chart != nil:
					row.Figures = append(row.Figures, &glintv1.Figure{Content: &glintv1.Figure_Chart{Chart: chartToProto(*f.Chart)}})
				case f.Image != nil:
					row.Figures = append(row.Figures, &glintv1.Figure{Content: &glintv1.Figure_Image{Image: imageToProto(*f.Image)}})
				}
			}
			block.Content = &glintv1.DocumentBlock_Row{Row: row}
		}
		out = append(out, block)
	}
	return out
}

var alignsToProto = map[string]glintv1.TableAlign{
	AlignLeft:   glintv1.TableAlign_TABLE_ALIGN_LEFT,
	AlignCenter: glintv1.TableAlign_TABLE_ALIGN_CENTER,
	AlignRight:  glintv1.TableAlign_TABLE_ALIGN_RIGHT,
}

func tableToProto(t Table) *glintv1.DocumentTable {
	out := &glintv1.DocumentTable{HeaderRow: t.HeaderRow, HeaderColumn: t.HeaderColumn}
	for _, r := range t.Rows {
		row := &glintv1.DocumentTableRow{}
		for _, c := range r.Cells {
			row.Cells = append(row.Cells, &glintv1.DocumentTableCell{Markdown: c.Markdown, Align: alignsToProto[c.Align]})
		}
		out.Rows = append(out.Rows, row)
	}
	return out
}

func imageToProto(img Image) *glintv1.DocumentImage {
	return &glintv1.DocumentImage{
		Id: img.ID, Description: img.Description, Caption: img.Caption, Width: img.Width, Height: img.Height, Size: img.Size,
		NamedByFile: img.Description == img.FileName,
	}
}

func chartToProto(c Chart) *glintv1.DocumentChart {
	return &glintv1.DocumentChart{
		Id: c.ID, Title: c.Title, Description: c.Description, Caption: c.Caption, ConnectionId: c.ConnectionID, Query: c.SQL,
		Config: c.Config, Filters: charts.FiltersToProto(c.Filters), FixedValues: FixedToProto(c.FixedValues),
	}
}

// present writes a document for the API, with the caller's access to it, and
// what they may see of each link card's item. Viewers never get its charts'
// SQL. Someone who has the document only through its own grants doesn't learn
// its folder.
func (s *Service) present(ctx context.Context, d Document) (*glintv1.Document, error) {
	level, folder, err := s.Store.Levels(ctx, d)
	if err != nil {
		return nil, err
	}
	targets, err := s.Store.Targets(ctx, d.Blocks)
	if err != nil {
		return nil, err
	}
	out := toProto(d, targets)
	out.Access = level.ToProto()
	out.FolderAccess = folder.ToProto()
	if folder == access.None {
		out.FolderId = ""
	}
	viewer := auth.CurrentUser(ctx).Role == auth.RoleViewer
	for _, b := range out.Blocks {
		for _, f := range b.GetRow().GetFigures() {
			c := f.GetChart()
			if c == nil {
				continue
			}
			if viewer {
				c.Query = ""
			}
			if c.CanQuery, err = s.Store.CanQuery(ctx, c.ConnectionId); err != nil {
				return nil, err
			}
		}
	}
	return out, nil
}

// requireQuery refuses charts whose SQL is new or changed, on connections the
// user can't query. old is the document as saved, or nil for a new one.
// Saved SQL runs without Can query, but writing SQL needs it.
func (s *Service) requireQuery(ctx context.Context, old *Document, in Input) error {
	saved := map[string]Chart{}
	if old != nil {
		for _, c := range old.Charts() {
			saved[c.ID] = c
		}
	}
	for _, c := range chartsOf(in.Blocks) {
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

// checkTargets refuses charts whose filters aren't in their SQL, as saving a
// chart does.
func (s *Service) checkTargets(ctx context.Context, in Input) error {
	for _, c := range chartsOf(in.Blocks) {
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

func (s *Service) GetDocument(ctx context.Context, req *connect.Request[glintv1.GetDocumentRequest]) (*connect.Response[glintv1.GetDocumentResponse], error) {
	if !validID(req.Msg.Id) {
		return nil, fail("get document", ErrNotFound)
	}
	d, err := s.Store.Get(ctx, req.Msg.Id)
	if err != nil {
		return nil, fail("get document", err)
	}
	out, err := s.present(ctx, d)
	if err != nil {
		return nil, fail("present document", err)
	}
	uploads, err := s.Images.Uploads(ctx)
	if err != nil {
		return nil, fail("get document", err)
	}
	return connect.NewResponse(&glintv1.GetDocumentResponse{Document: out, ImageUploads: uploads}), nil
}

// copyImages copies the images from other documents that in holds into the
// document it's for, which is empty for a new one, and points in at the
// copies. An image that's in twice, such as one pasted again, gets a copy too.
func (s *Service) copyImages(ctx context.Context, documentID string, in Input) error {
	var figures []*Image
	var ids []string
	for _, b := range in.Blocks {
		for _, f := range b.Row.Figures {
			if f.Image != nil {
				figures = append(figures, f.Image)
				ids = append(ids, f.Image.ID)
			}
		}
	}
	copies, err := s.Images.Copy(ctx, documentID, ids)
	if err != nil {
		return err
	}
	for n, img := range figures {
		img.ID = copies[n]
	}
	return nil
}

func (s *Service) CreateDocument(ctx context.Context, req *connect.Request[glintv1.CreateDocumentRequest]) (*connect.Response[glintv1.CreateDocumentResponse], error) {
	const action = "create document"
	in, err := CheckInput(req.Msg.Input)
	if err != nil {
		return nil, err
	}
	if !validID(req.Msg.FolderId) {
		return nil, fail(action, folders.ErrNotFound)
	}
	if err := s.checkTargets(ctx, in); err != nil {
		return nil, fail(action, err)
	}
	if err := s.requireQuery(ctx, nil, in); err != nil {
		return nil, fail(action, err)
	}
	if err := s.Store.CheckLinks(ctx, nil, in.Blocks); err != nil {
		return nil, fail(action, err)
	}
	if err := s.copyImages(ctx, "", in); err != nil {
		return nil, fail(action, err)
	}
	// An AI app's name stays with what it made, for Settings and the byline.
	d, err := s.Store.Create(ctx, auth.CurrentUser(ctx).ID, req.Msg.FolderId, auth.AppName(ctx), in)
	if err != nil {
		return nil, fail(action, err)
	}
	out, err := s.present(ctx, d)
	if err != nil {
		return nil, fail("present document", err)
	}
	return connect.NewResponse(&glintv1.CreateDocumentResponse{Document: out}), nil
}

func (s *Service) UpdateDocument(ctx context.Context, req *connect.Request[glintv1.UpdateDocumentRequest]) (*connect.Response[glintv1.UpdateDocumentResponse], error) {
	const action = "update document"
	in, err := CheckInput(req.Msg.Input)
	if err != nil {
		return nil, err
	}
	if !validID(req.Msg.Id) {
		return nil, fail(action, ErrNotFound)
	}
	if err := s.checkTargets(ctx, in); err != nil {
		return nil, fail(action, err)
	}
	old, err := s.Store.Get(ctx, req.Msg.Id)
	if err != nil {
		return nil, fail(action, err)
	}
	if err := s.requireQuery(ctx, &old, in); err != nil {
		return nil, fail(action, err)
	}
	if err := s.Store.CheckLinks(ctx, old.Blocks, in.Blocks); err != nil {
		return nil, fail(action, err)
	}
	// Only an editor makes copies for it.
	if level, _, err := s.Store.Levels(ctx, old); err != nil {
		return nil, fail(action, err)
	} else if level < access.Editor {
		return nil, fail(action, ErrViewOnly)
	}
	if err := s.copyImages(ctx, old.ID, in); err != nil {
		return nil, fail(action, err)
	}
	d, err := s.Store.Update(ctx, auth.CurrentUser(ctx).ID, req.Msg.Id, req.Msg.Version, req.Msg.Overwrite, in)
	if err != nil {
		return nil, fail(action, err)
	}
	out, err := s.present(ctx, d)
	if err != nil {
		return nil, fail("present document", err)
	}
	return connect.NewResponse(&glintv1.UpdateDocumentResponse{Document: out}), nil
}

func (s *Service) RenameDocument(ctx context.Context, req *connect.Request[glintv1.RenameDocumentRequest]) (*connect.Response[glintv1.RenameDocumentResponse], error) {
	name, err := folders.CleanName(req.Msg.Name)
	if err != nil {
		return nil, err
	}
	if !validID(req.Msg.Id) {
		return nil, fail("rename document", ErrNotFound)
	}
	d, err := s.Store.Rename(ctx, auth.CurrentUser(ctx).ID, req.Msg.Id, name)
	if err != nil {
		return nil, fail("rename document", err)
	}
	out, err := s.present(ctx, d)
	if err != nil {
		return nil, fail("present document", err)
	}
	return connect.NewResponse(&glintv1.RenameDocumentResponse{Document: out}), nil
}

func (s *Service) MoveDocument(ctx context.Context, req *connect.Request[glintv1.MoveDocumentRequest]) (*connect.Response[glintv1.MoveDocumentResponse], error) {
	if !validID(req.Msg.Id) {
		return nil, fail("move document", ErrNotFound)
	}
	if !validID(req.Msg.FolderId) {
		return nil, fail("move document", folders.ErrNotFound)
	}
	d, err := s.Store.Move(ctx, auth.CurrentUser(ctx).ID, req.Msg.Id, req.Msg.FolderId)
	if err != nil {
		return nil, fail("move document", err)
	}
	out, err := s.present(ctx, d)
	if err != nil {
		return nil, fail("present document", err)
	}
	return connect.NewResponse(&glintv1.MoveDocumentResponse{Document: out}), nil
}

func (s *Service) DeleteDocument(ctx context.Context, req *connect.Request[glintv1.DeleteDocumentRequest]) (*connect.Response[glintv1.DeleteDocumentResponse], error) {
	if !validID(req.Msg.Id) {
		return nil, fail("delete document", ErrNotFound)
	}
	if err := s.Store.Delete(ctx, auth.CurrentUser(ctx).ID, req.Msg.Id); err != nil {
		return nil, fail("delete document", err)
	}
	return connect.NewResponse(&glintv1.DeleteDocumentResponse{}), nil
}

func (s *Service) GetDocumentGrants(ctx context.Context, req *connect.Request[glintv1.GetDocumentGrantsRequest]) (*connect.Response[glintv1.GetDocumentGrantsResponse], error) {
	if !validID(req.Msg.DocumentId) {
		return nil, fail("get document grants", ErrNotFound)
	}
	sharing, err := s.Store.Sharing(ctx, req.Msg.DocumentId)
	if err != nil {
		return nil, fail("get document grants", err)
	}
	return connect.NewResponse(&glintv1.GetDocumentGrantsResponse{Sharing: folders.SharingToProto(sharing)}), nil
}

func (s *Service) SetDocumentGrants(ctx context.Context, req *connect.Request[glintv1.SetDocumentGrantsRequest]) (*connect.Response[glintv1.SetDocumentGrantsResponse], error) {
	if !validID(req.Msg.DocumentId) {
		return nil, fail("set document grants", ErrNotFound)
	}
	list, err := folders.ItemGrantsFromProto(req.Msg.Grants)
	if err != nil {
		return nil, err
	}
	if err := s.Store.Share(ctx, req.Msg.DocumentId, list); err != nil {
		return nil, fail("set document grants", err)
	}
	return connect.NewResponse(&glintv1.SetDocumentGrantsResponse{}), nil
}

func (s *Service) StartDocumentImage(ctx context.Context, req *connect.Request[glintv1.StartDocumentImageRequest]) (*connect.Response[glintv1.StartDocumentImageResponse], error) {
	id, link, err := s.Images.Start(ctx, req.Msg.DocumentId, req.Msg.FileName)
	if err != nil {
		return nil, fail("start image upload", err)
	}
	return connect.NewResponse(&glintv1.StartDocumentImageResponse{ImageId: id, UploadUrl: link}), nil
}

func (s *Service) FinishDocumentImage(ctx context.Context, req *connect.Request[glintv1.FinishDocumentImageRequest]) (*connect.Response[glintv1.FinishDocumentImageResponse], error) {
	img, err := s.Images.Finish(ctx, req.Msg.DocumentId, req.Msg.ImageId)
	if err != nil {
		return nil, fail("finish image upload", err)
	}
	return connect.NewResponse(&glintv1.FinishDocumentImageResponse{Image: img.ToProto(), HasLocation: img.HasLocation}), nil
}

func (s *Service) UploadDocumentImage(ctx context.Context, req *connect.Request[glintv1.UploadDocumentImageRequest]) (*connect.Response[glintv1.UploadDocumentImageResponse], error) {
	if len(req.Msg.Data) > MaxUpload {
		return nil, invalid(fmt.Sprintf("Send an image of at most %d MB this way. People can add larger ones on the website.", MaxUpload>>20))
	}
	// Only the website adds images to anything else.
	if req.Msg.DocumentId == "" {
		return nil, fail("upload image", images.ErrDocumentNotFound)
	}
	img, err := s.Images.Upload(ctx, req.Msg.DocumentId, req.Msg.FileName, bytes.NewReader(req.Msg.Data), int64(len(req.Msg.Data)))
	if err != nil {
		return nil, fail("upload image", err)
	}
	return connect.NewResponse(&glintv1.UploadDocumentImageResponse{Image: img.ToProto(), HasLocation: img.HasLocation}), nil
}

func validID(id string) bool {
	return uuid.Validate(id) == nil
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
	if code, message, ok := images.Explain(err); ok {
		return tell(code, message)
	}
	switch {
	case errors.As(err, &already):
		return already
	case errors.Is(err, ErrImageNotFound):
		return tell(connect.CodeFailedPrecondition, "An image isn't this document's, or was removed. Add it again.")
	case errors.Is(err, ErrNotFound):
		return tell(connect.CodeNotFound, "This document doesn't exist any more.")
	case errors.Is(err, ErrChartNotFound):
		return tell(connect.CodeNotFound, "This chart isn't in the document any more. Open the document again.")
	case errors.Is(err, folders.ErrNotFound):
		return tell(connect.CodeNotFound, "This folder doesn't exist any more.")
	case errors.Is(err, access.ErrAboveOwn), errors.Is(err, access.ErrBelowFolder),
		errors.Is(err, access.ErrItemLevel), errors.Is(err, access.ErrUnknownPrincipal):
		return folders.Fail(action, err)
	case errors.Is(err, ErrViewOnly):
		return tell(connect.CodePermissionDenied, "You can only view this document. Ask whoever shared it with you for Editor access.")
	case errors.Is(err, ErrNeedsFolder):
		return tell(connect.CodePermissionDenied, "Moving or deleting a document needs Editor access to its folder. It was only shared with you.")
	case errors.Is(err, folders.ErrDenied):
		return tell(connect.CodePermissionDenied, "You can only view this folder. Ask someone who manages it for Editor access.")
	case errors.Is(err, ErrConflict):
		return tell(connect.CodeAborted, "Someone else saved this document since you opened it.")
	case errors.Is(err, ErrNoConnection):
		return tell(connect.CodeFailedPrecondition, "A chart's database connection doesn't exist any more. Choose another.")
	case errors.Is(err, ErrLinkGone):
		return tell(connect.CodeFailedPrecondition, "A link card points to something that was deleted. Remove the card, or link it to something else.")
	case errors.Is(err, ErrLinkDenied):
		return tell(connect.CodePermissionDenied, "A link card points to something you can't open, or that doesn't exist. Link only to what you can open.")
	case errors.Is(err, ErrUnstorable):
		return invalid("Remove the null characters from the document. Glint can't store them.")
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
