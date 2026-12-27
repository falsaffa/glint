package contexts

import (
	"context"
	"errors"
	"fmt"
	"slices"

	"connectrpc.com/connect"
	"github.com/google/uuid"
	"google.golang.org/protobuf/proto"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/charts"
	"github.com/falsaffa/glint/backend/internal/dashboards"
	"github.com/falsaffa/glint/backend/internal/documents"
	"github.com/falsaffa/glint/backend/internal/images"
)

// A saved chart that a document links to is shown there as it is now. In an
// entry it's one of the copy's own, in a row of this height.
const linkedChartHeight, linkedChartSplit = 360, 6

// heldDocument is a document's body as an attachment holds it. Each block has
// only what its kind has, so that one that wasn't changed is written the same.
func heldDocument(blocks []documents.Block) Held {
	var held Held
	for _, b := range blocks {
		block := documents.Block{ID: b.ID, Kind: b.Kind}
		switch b.Kind {
		case documents.TextBlock:
			block.Markdown = b.Markdown
		case documents.TableBlock:
			block.Table = b.Table
		case documents.LinkBlock:
			block.Link = documents.Link{Kind: b.Link.Kind, TargetID: b.Link.TargetID, Caption: b.Link.Caption}
		case documents.RowBlock:
			block.Row = b.Row
		}
		figures := slices.Clone(b.Row.Figures)
		for j, f := range figures {
			if c := f.Chart; c != nil {
				held.Charts = append(held.Charts, dashboards.Chart{
					ID: c.ID, Title: c.Title, Description: c.Description, ConnectionID: c.ConnectionID, SQL: c.SQL, Config: c.Config, Filters: c.Filters,
				})
				figures[j].Chart = &documents.Chart{ID: c.ID, Caption: c.Caption, FixedValues: c.FixedValues}
			}
		}
		block.Row.Figures = figures
		held.Blocks = append(held.Blocks, block)
	}
	return held
}

// document writes a document's body for the API. list are its charts, with what
// the user can see of them. Someone who doesn't get a chart's filters doesn't
// get the values chosen for them either.
func (h *Held) document(list []*glintv1.DashboardChart, targets map[string]documents.Target) []*glintv1.DocumentBlock {
	out := documents.BlocksToProto(h.Blocks, targets)
	for _, c := range chartsIn(out) {
		i := slices.IndexFunc(list, func(o *glintv1.DashboardChart) bool { return o.Id == c.Id })
		if i < 0 {
			continue
		}
		from := list[i]
		c.Title, c.Description, c.ConnectionId, c.CanQuery = from.Title, from.Description, from.ConnectionId, from.CanQuery
		c.Query, c.Config, c.Filters = from.Query, from.Config, from.Filters
		if c.Query == "" {
			c.FixedValues = nil
		}
	}
	return out
}

func chartsIn(blocks []*glintv1.DocumentBlock) []*glintv1.DocumentChart {
	var out []*glintv1.DocumentChart
	for _, b := range blocks {
		for _, f := range b.GetRow().GetFigures() {
			if c := f.GetChart(); c != nil {
				out = append(out, c)
			}
		}
	}
	return out
}

func (s *Service) copyDocument(ctx context.Context, v viewer, id string, a *Attachment) error {
	err := documents.ErrNotFound
	var d documents.Document
	if uuid.Validate(id) == nil {
		d, err = s.Documents.Get(ctx, id)
	}
	if errors.Is(err, documents.ErrNotFound) {
		return auth.Tell(connect.CodeNotFound, "The document to attach doesn't exist any more, or you can't open it.")
	}
	if err != nil {
		return err
	}
	a.describe(d.Name, d.Description)
	blocks, err := s.ownCharts(ctx, d.Blocks)
	if err != nil {
		return err
	}
	held := heldDocument(blocks)
	for _, c := range held.Charts {
		if err := v.mayAttach(c, c.Title); err != nil {
			return err
		}
	}
	if len(held.Charts) > documents.MaxCharts {
		return auth.Tell(connect.CodeFailedPrecondition, fmt.Sprintf("With the saved charts it links to, the document has more than %d charts, which is the most a copy can hold.", documents.MaxCharts))
	}
	if err := s.ownImages(ctx, held.Blocks, nil); err != nil {
		return err
	}
	return a.hold(DocumentAttachment, held)
}

// ownCharts puts a copy of each saved chart that a document links to in its
// place, as it is now, so that nothing in the entry changes by itself. A link
// to one that was deleted shows nothing, and is left out.
func (s *Service) ownCharts(ctx context.Context, blocks []documents.Block) ([]documents.Block, error) {
	var out []documents.Block
	for _, b := range blocks {
		if b.Kind != documents.LinkBlock || b.Link.Kind != documents.LinkChart {
			out = append(out, b)
			continue
		}
		if b.Link.TargetID == "" {
			continue
		}
		chart, err := s.Charts.Get(ctx, auth.CurrentUser(ctx).ID, b.Link.TargetID)
		if errors.Is(err, charts.ErrNotFound) {
			return nil, auth.Tell(connect.CodePermissionDenied, "The document shows a saved chart that you can't open, so you can't attach it. Ask whoever made the document to share the chart with you.")
		}
		if err != nil {
			return nil, err
		}
		own := &documents.Chart{
			ID: uuid.NewString(), Title: chart.Name, Description: chart.Description, Caption: b.Link.Caption,
			ConnectionID: chart.ConnectionID, SQL: chart.SQL, Config: chart.Config, Filters: chart.Filters,
		}
		// The chart may have lost a filter since it was linked.
		for _, value := range b.Link.FixedValues {
			if slices.ContainsFunc(chart.Filters, func(f charts.Filter) bool { return f.ID == value.FilterID }) {
				own.FixedValues = append(own.FixedValues, value)
			}
		}
		out = append(out, documents.Block{ID: uuid.NewString(), Kind: documents.RowBlock, Row: documents.Row{
			Height: linkedChartHeight, Split: linkedChartSplit, Figures: []documents.Figure{{Chart: own}},
		}})
	}
	return out, nil
}

// ownImages copies the images that the attachment didn't have in the image
// bucket, so that they stay when a document's are deleted, and points blocks at
// the copies. was is what the attachment held, or nil.
func (s *Service) ownImages(ctx context.Context, blocks []documents.Block, was *Held) error {
	had := map[string]documents.Image{}
	if was != nil {
		for _, img := range imagesIn(was.Blocks) {
			had[img.ID] = *img
		}
	}
	var (
		added []*documents.Image
		ids   []string
		seen  = map[string]bool{}
	)
	for _, img := range imagesIn(blocks) {
		if old, ok := had[img.ID]; ok && !seen[img.ID] {
			img.Width, img.Height, img.Size, img.FileName = old.Width, old.Height, old.Size, old.FileName
		} else {
			added, ids = append(added, img), append(ids, img.ID)
		}
		seen[img.ID] = true
	}
	if len(added) == 0 {
		return nil
	}
	copies, err := s.Images.Copy(ctx, "", ids)
	if err != nil {
		return err
	}
	about, err := s.Images.About(ctx, copies)
	if err != nil {
		return err
	}
	for i, img := range added {
		info, ok := about[copies[i]]
		if !ok {
			return images.ErrNotFound
		}
		img.ID, img.Width, img.Height, img.Size, img.FileName = info.ID, int32(info.Width), int32(info.Height), info.Size, info.FileName
	}
	return nil
}

// imagesIn are the images in a document's body, to read or change.
func imagesIn(blocks []documents.Block) []*documents.Image {
	var out []*documents.Image
	for _, b := range blocks {
		for _, f := range b.Row.Figures {
			if f.Image != nil {
				out = append(out, f.Image)
			}
		}
	}
	return out
}

// imageIDs are those of every image in an entry's attachments.
func (c Content) imageIDs() []string {
	var out []string
	for _, a := range c.Attachments {
		if a.Holds != nil {
			for _, img := range imagesIn(a.Holds.Blocks) {
				out = append(out, img.ID)
			}
		}
	}
	return out
}

// changeDocument puts a document in a, as it was changed in the entry.
func (s *Service) changeDocument(ctx context.Context, v viewer, in *glintv1.AttachedDocument, was Attachment, a *Attachment) error {
	if a.Name == "" {
		return invalid("Name each attachment.")
	}
	blocks := proto.CloneOf(in).GetBlocks()
	for _, b := range blocks {
		if b.GetLink().GetKind() == glintv1.LinkKind_LINK_KIND_CHART {
			return invalid("A document in an entry has charts of its own, and no links to saved ones. Add a copy of the chart.")
		}
	}
	var held Held
	list := chartsIn(blocks)
	var plain []*glintv1.DashboardChart
	for _, c := range list {
		plain = append(plain, &glintv1.DashboardChart{
			Id: c.Id, Title: c.Title, Description: c.Description, ConnectionId: c.ConnectionId, Query: c.Query, Config: c.Config, Filters: c.Filters,
		})
	}
	_, err := s.changedCharts(ctx, v, plain, was.Holds, func(all []*glintv1.DashboardChart) ([]dashboards.Chart, error) {
		for i, c := range all {
			to := list[i]
			to.Id, to.ConnectionId, to.Query, to.Config, to.Filters = c.Id, c.ConnectionId, c.Query, c.Config, c.Filters
			// They never saw the values of a chart whose SQL they never saw.
			if old, ok := was.Holds.chart(c.Id); ok && !v.seesSQL(old.ConnectionID) {
				to.FixedValues = documents.FixedToProto(was.Holds.fixedValues(c.Id))
			}
		}
		checked, err := documents.CheckInput(&glintv1.DocumentInput{Name: a.Name, Blocks: blocks})
		held = heldDocument(checked.Blocks)
		return held.Charts, err
	})
	if errors.Is(err, documents.ErrNoConnection) {
		return ErrNoConnection
	}
	if err != nil {
		return err
	}
	for i := range held.Blocks {
		if held.Blocks[i].ID == "" {
			held.Blocks[i].ID = uuid.NewString()
		}
	}
	var before []documents.Block
	if was.Holds != nil {
		before = was.Holds.Blocks
	}
	if err := s.Documents.CheckLinks(ctx, before, held.Blocks); err != nil {
		return err
	}
	if err := s.ownImages(ctx, held.Blocks, was.Holds); err != nil {
		return err
	}
	return a.hold(DocumentAttachment, held)
}

// fixedValues are those that a document shows one of its charts with.
func (h *Held) fixedValues(chartID string) []documents.FixedValue {
	for _, b := range h.Blocks {
		for _, f := range b.Row.Figures {
			if f.Chart != nil && f.Chart.ID == chartID {
				return f.Chart.FixedValues
			}
		}
	}
	return nil
}
