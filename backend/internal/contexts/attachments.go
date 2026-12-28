package contexts

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"slices"

	"connectrpc.com/connect"
	"github.com/google/uuid"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/charts"
	"github.com/falsaffa/glint/backend/internal/dashboards"
	"github.com/falsaffa/glint/backend/internal/documents"
)

// Charts, dashboards, and documents attached to an entry are its own copies,
// with no link to what they were copied from. See
// docs/specs/20261226211745-context-attachments.md.

const (
	// maxAttachments is the most that one entry can have, and
	// maxAttachmentBytes how much JSON they can take together, since each
	// version of the entry has them all.
	maxAttachments, maxAttachmentBytes = 50, 4 << 20
)

// AttachmentKind is what an attachment holds.
type AttachmentKind string

const (
	ChartAttachment     AttachmentKind = "chart"
	DashboardAttachment AttachmentKind = "dashboard"
	DocumentAttachment  AttachmentKind = "document"
)

var attachmentKinds = map[AttachmentKind]glintv1.AttachmentKind{
	ChartAttachment:     glintv1.AttachmentKind_ATTACHMENT_KIND_CHART,
	DashboardAttachment: glintv1.AttachmentKind_ATTACHMENT_KIND_DASHBOARD,
	DocumentAttachment:  glintv1.AttachmentKind_ATTACHMENT_KIND_DOCUMENT,
}

// Attachment is a copy of a chart, a dashboard, or a document, kept with an entry.
type Attachment struct {
	ID          string         `json:"id"`
	Kind        AttachmentKind `json:"kind"`
	Name        string         `json:"name"`
	Description string         `json:"description"`
	// Titles are those of a dashboard's or a document's charts.
	Titles []string `json:"titles"`
	// Connections are those its charts are on. Unlike a metric's, they stay here
	// once they're deleted.
	Connections []string `json:"connections"`
	// Fingerprint differs when Holds does.
	Fingerprint string `json:"fingerprint"`
	// Holds is nil where only the rest was read, as for a list.
	Holds *Held `json:"content,omitempty"`
}

// Held is what's in an attachment.
type Held struct {
	// Charts has one for a chart, without a title or a place. A document's have
	// no place either: Blocks say where they are.
	Charts  []dashboards.Chart  `json:"charts"`
	Texts   []dashboards.Text   `json:"texts,omitempty"`
	Filters []dashboards.Filter `json:"filters,omitempty"`
	// Blocks are a document's body. The charts in it have only what a chart
	// elsewhere doesn't, such as a caption, and the rest is in Charts.
	Blocks []documents.Block `json:"blocks,omitempty"`
}

// same says whether two attachments are equal, whatever was read of them.
func (a Attachment) same(o Attachment) bool {
	return a.ID == o.ID && a.Kind == o.Kind && a.Name == o.Name && a.Description == o.Description && a.Fingerprint == o.Fingerprint
}

// hold puts content in an attachment, with what's kept beside it.
func (a *Attachment) hold(kind AttachmentKind, held Held) error {
	fingerprint, err := held.fingerprint(kind)
	if err != nil {
		return err
	}
	a.Kind, a.Fingerprint, a.Holds, a.Titles, a.Connections = kind, fingerprint, &held, nil, nil
	for _, c := range held.Charts {
		if kind != ChartAttachment {
			a.Titles = append(a.Titles, c.Title)
		}
		if c.ConnectionID != "" && !slices.Contains(a.Connections, c.ConnectionID) {
			a.Connections = append(a.Connections, c.ConnectionID)
		}
	}
	return nil
}

func (h Held) fingerprint(kind AttachmentKind) (string, error) {
	same := h
	same.Charts = slices.Clone(h.Charts)
	for i := range same.Charts {
		same.Charts[i].Filters = notNil(same.Charts[i].Filters)
	}
	same.Filters = slices.Clone(h.Filters)
	for i := range same.Filters {
		same.Filters[i].Links = notNil(same.Filters[i].Links)
	}
	text, err := json.Marshal(same)
	if err != nil {
		return "", err
	}
	// The database and the API write the same JSON in different ways.
	var value any
	if err := json.Unmarshal(text, &value); err != nil {
		return "", err
	}
	if text, err = json.Marshal(value); err != nil {
		return "", err
	}
	sum := sha256.Sum256(append([]byte(kind+"\n"), text...))
	return hex.EncodeToString(sum[:8]), nil
}

// chart finds one by its ID.
func (h *Held) chart(id string) (dashboards.Chart, bool) {
	if h != nil {
		for _, c := range h.Charts {
			if c.ID == id {
				return c, true
			}
		}
	}
	return dashboards.Chart{}, false
}

// ChartGetter opens a saved chart, for someone who can see it. charts.Store is one.
type ChartGetter interface {
	Get(ctx context.Context, userID, id string) (charts.Chart, error)
}

// DashboardGetter opens a dashboard, for someone who can see it.
// dashboards.Store is one.
type DashboardGetter interface {
	Get(ctx context.Context, userID, id string) (dashboards.Dashboard, error)
}

// DocumentGetter opens a document, for someone who can see it, and knows what
// they may see of what its link cards point to. documents.Store is one.
type DocumentGetter interface {
	Get(ctx context.Context, id string) (documents.Document, error)
	Targets(ctx context.Context, blocks []documents.Block) (map[string]documents.Target, error)
	CheckLinks(ctx context.Context, old, blocks []documents.Block) error
}

// gone says whether a connection was deleted.
func (v viewer) gone(connectionID string) bool { return v.names[connectionID] == "" }

// seesSQL says whether the user gets the SQL of an attached chart. Without a
// connection to ask about, only those who can query them all do.
func (v viewer) seesSQL(connectionID string) bool {
	if v.gone(connectionID) {
		return v.all
	}
	return v.canQuery(connectionID)
}

// attachment writes one for the API, without what it holds.
func (v viewer) attachment(a Attachment) *glintv1.ContextAttachment {
	outline := &glintv1.AttachmentOutline{Kind: attachmentKinds[a.Kind], Charts: a.Titles, Fingerprint: a.Fingerprint}
	for _, id := range a.Connections {
		if !v.gone(id) {
			outline.ConnectionIds = append(outline.ConnectionIds, id)
		}
	}
	return &glintv1.ContextAttachment{Id: a.ID, Name: a.Name, Description: a.Description, Outline: outline}
}

// opened writes an attachment for the API, with what the user can see of what
// it holds.
func (s *Service) opened(ctx context.Context, v viewer, a Attachment) (*glintv1.ContextAttachment, error) {
	out := v.attachment(a)
	var list []*glintv1.DashboardChart
	for _, c := range a.Holds.Charts {
		p := dashboards.ChartToProto(c)
		p.CanQuery = !v.gone(c.ConnectionID) && v.canQuery(c.ConnectionID)
		if !v.seesSQL(c.ConnectionID) {
			p.Query, p.Config, p.Filters = "", "", nil
		}
		if v.gone(c.ConnectionID) {
			p.ConnectionId = ""
		}
		list = append(list, p)
	}
	switch a.Kind {
	case DashboardAttachment:
		out.Content = &glintv1.ContextAttachment_Dashboard{Dashboard: &glintv1.AttachedDashboard{
			Charts: list, Texts: dashboards.TextsToProto(a.Holds.Texts), Filters: dashboards.FiltersToProto(a.Holds.Filters),
		}}
		return out, nil
	case DocumentAttachment:
		targets, err := s.Documents.Targets(ctx, a.Holds.Blocks)
		if err != nil {
			return nil, err
		}
		out.Content = &glintv1.ContextAttachment_Document{Document: &glintv1.AttachedDocument{Blocks: a.Holds.document(list, targets)}}
		return out, nil
	}
	c := list[0]
	out.Content = &glintv1.ContextAttachment_Chart{Chart: &glintv1.AttachedChart{
		ConnectionId: c.ConnectionId, Query: c.Query, Config: c.Config, Filters: c.Filters, CanQuery: c.CanQuery,
	}}
	return out, nil
}

// checkAttachments tidies and checks what someone wants to attach. old are
// those saved now, with what they hold. One that isn't changed isn't checked
// again, so that someone who can't query its database can still save the rest.
func (s *Service) checkAttachments(ctx context.Context, v viewer, in []*glintv1.ContextAttachment, old []Attachment) ([]Attachment, error) {
	if len(in) > maxAttachments {
		return nil, invalid(fmt.Sprintf("Attach at most %d charts, dashboards, and documents.", maxAttachments))
	}
	var (
		out  []Attachment
		used = map[string]bool{}
		size int
	)
	for _, one := range in {
		var was Attachment
		if one.GetId() != "" {
			i := slices.IndexFunc(old, func(a Attachment) bool { return a.ID == one.Id })
			if i < 0 {
				return nil, auth.Tell(connect.CodeFailedPrecondition, "One of the attachments isn't on this entry. Open the entry again. To attach something new, leave out its id.")
			}
			if used[one.Id] {
				return nil, invalid("The same attachment is there twice. Leave out the id of a new one.")
			}
			used[one.Id], was = true, old[i]
		}
		a, err := s.checkAttachment(ctx, v, one, was)
		if err != nil {
			return nil, err
		}
		text, err := json.Marshal(a.Holds)
		if err != nil {
			return nil, err
		}
		if size += len(text); size > maxAttachmentBytes {
			return nil, invalid("The attachments are too large together. They can take at most 4 MB. Remove one, or attach a chart instead of all that it's in.")
		}
		out = append(out, a)
	}
	return out, nil
}

// checkAttachment checks one. was is what it's a change to, or empty.
func (s *Service) checkAttachment(ctx context.Context, v viewer, in *glintv1.ContextAttachment, was Attachment) (Attachment, error) {
	a := was
	if a.ID == "" {
		a.ID = uuid.NewString()
	}
	var err error
	if in.GetName() != "" {
		if a.Name, err = cleanName(in.Name); err != nil {
			return a, err
		}
	}
	if in.GetName() != "" || in.GetDescription() != "" {
		if a.Description, err = charts.CleanDescription(in.GetDescription()); err != nil {
			return a, err
		}
	}
	switch from := in.GetContent().(type) {
	case nil:
		if was.ID == "" {
			return a, invalid("Say what to attach, with copy_chart_id, copy_dashboard_id, or copy_document_id.")
		}
		return a, nil
	case *glintv1.ContextAttachment_CopyChartId:
		err = s.copyChart(ctx, v, from.CopyChartId, &a)
	case *glintv1.ContextAttachment_CopyDashboardId:
		err = s.copyDashboard(ctx, v, from.CopyDashboardId, &a)
	case *glintv1.ContextAttachment_CopyDocumentId:
		err = s.copyDocument(ctx, v, from.CopyDocumentId, &a)
	case *glintv1.ContextAttachment_Chart:
		err = s.changeChart(ctx, v, from.Chart, was, &a)
	case *glintv1.ContextAttachment_Dashboard:
		err = s.changeDashboard(ctx, v, from.Dashboard, was, &a)
	case *glintv1.ContextAttachment_Document:
		err = s.changeDocument(ctx, v, from.Document, was, &a)
	}
	return a, err
}

// describe gives a new copy the name and description of what it's from, unless
// it was given others.
func (a *Attachment) describe(name, description string) {
	if a.Name == "" {
		a.Name = name
	}
	if a.Description == "" {
		a.Description = description
	}
}

func (s *Service) copyChart(ctx context.Context, v viewer, id string, a *Attachment) error {
	err := charts.ErrNotFound
	var chart charts.Chart
	if uuid.Validate(id) == nil {
		chart, err = s.Charts.Get(ctx, auth.CurrentUser(ctx).ID, id)
	}
	if errors.Is(err, charts.ErrNotFound) {
		return auth.Tell(connect.CodeNotFound, "The chart to attach doesn't exist any more, or you can't open it.")
	}
	if err != nil {
		return err
	}
	a.describe(chart.Name, chart.Description)
	c := dashboards.Chart{ID: uuid.NewString(), ConnectionID: chart.ConnectionID, SQL: chart.SQL, Config: chart.Config, Filters: chart.Filters}
	if err := v.mayAttach(c, chart.Name); err != nil {
		return err
	}
	return a.hold(ChartAttachment, Held{Charts: []dashboards.Chart{c}})
}

func (s *Service) copyDashboard(ctx context.Context, v viewer, id string, a *Attachment) error {
	err := dashboards.ErrNotFound
	var d dashboards.Dashboard
	if uuid.Validate(id) == nil {
		d, err = s.Dashboards.Get(ctx, auth.CurrentUser(ctx).ID, id)
	}
	if errors.Is(err, dashboards.ErrNotFound) {
		return auth.Tell(connect.CodeNotFound, "The dashboard to attach doesn't exist any more, or you can't open it.")
	}
	if err != nil {
		return err
	}
	a.describe(d.Name, d.Description)
	for _, c := range d.Charts {
		if err := v.mayAttach(c, c.Title); err != nil {
			return err
		}
	}
	return a.hold(DashboardAttachment, Held{Charts: d.Charts, Texts: d.Texts, Filters: d.Filters})
}

// mayAttach refuses a chart whose SQL the user couldn't write themselves,
// since attaching it gives the SQL to others.
func (v viewer) mayAttach(c dashboards.Chart, title string) error {
	switch {
	case v.gone(c.ConnectionID):
		return auth.Tell(connect.CodeFailedPrecondition, fmt.Sprintf("The database of the chart “%s” was deleted. Choose another for it first.", title))
	case !v.canQuery(c.ConnectionID):
		return auth.Tell(connect.CodePermissionDenied, fmt.Sprintf("You can't query the database of the chart “%s”, so you can't attach it. Ask an admin for Can query on it.", title))
	}
	return nil
}

// changeChart puts a chart in a, as it was changed in the entry.
func (s *Service) changeChart(ctx context.Context, v viewer, in *glintv1.AttachedChart, was Attachment, a *Attachment) error {
	if a.Name == "" {
		return invalid("Name each attachment.")
	}
	id := uuid.NewString()
	if was.Kind == ChartAttachment {
		id = was.Holds.Charts[0].ID
	}
	list, err := s.changedCharts(ctx, v, []*glintv1.DashboardChart{{
		// It goes by the attachment's name.
		Id: id, Title: a.Name, ConnectionId: in.GetConnectionId(), Query: in.GetQuery(), Config: in.GetConfig(), Filters: in.GetFilters(),
	}}, was.Holds, func(all []*glintv1.DashboardChart) ([]dashboards.Chart, error) {
		c, err := dashboards.CheckChartContent(all[0])
		return []dashboards.Chart{c}, err
	})
	if err != nil {
		return err
	}
	list[0].Title = ""
	return a.hold(ChartAttachment, Held{Charts: list})
}

// changeDashboard puts a dashboard in a, as it was changed in the entry.
func (s *Service) changeDashboard(ctx context.Context, v viewer, in *glintv1.AttachedDashboard, was Attachment, a *Attachment) error {
	if a.Name == "" {
		return invalid("Name each attachment.")
	}
	var held Held
	list, err := s.changedCharts(ctx, v, in.GetCharts(), was.Holds, func(all []*glintv1.DashboardChart) ([]dashboards.Chart, error) {
		checked, err := dashboards.CheckInput(&glintv1.DashboardInput{Name: a.Name, Charts: all, Filters: in.GetFilters(), Texts: in.GetTexts()})
		held.Texts, held.Filters = checked.Texts, checked.Filters
		return checked.Charts, err
	})
	if err != nil {
		return err
	}
	for i := range held.Texts {
		if held.Texts[i].ID == "" {
			held.Texts[i].ID = uuid.NewString()
		}
	}
	held.Charts = list
	return a.hold(DashboardAttachment, held)
}

// changedCharts checks charts that someone changed in an entry. was is what
// the attachment held, or nil. The database of a chart that isn't changed isn't
// asked for, and one whose SQL the user never saw keeps all but its title,
// description, and place.
func (s *Service) changedCharts(ctx context.Context, v viewer, in []*glintv1.DashboardChart, was *Held, check func([]*glintv1.DashboardChart) ([]dashboards.Chart, error)) ([]dashboards.Chart, error) {
	var all []*glintv1.DashboardChart
	for _, c := range in {
		c := &glintv1.DashboardChart{
			Id: c.GetId(), Title: c.GetTitle(), Description: c.GetDescription(), ConnectionId: c.GetConnectionId(),
			Query: c.GetQuery(), Config: c.GetConfig(), Place: c.GetPlace(), Filters: c.GetFilters(),
		}
		if c.Id == "" {
			c.Id = uuid.NewString()
		}
		if old, ok := was.chart(c.Id); ok {
			switch {
			case !v.seesSQL(old.ConnectionID):
				kept := dashboards.ChartToProto(old)
				c.ConnectionId, c.Query, c.Config, c.Filters = kept.ConnectionId, kept.Query, kept.Config, kept.Filters
			case c.ConnectionId == "" && v.gone(old.ConnectionID):
				c.ConnectionId = old.ConnectionID
			}
		}
		all = append(all, c)
	}
	list, err := check(all)
	if err != nil {
		return nil, err
	}
	for _, c := range list {
		old, ok := was.chart(c.ID)
		sameSQL := ok && old.SQL == c.SQL && old.ConnectionID == c.ConnectionID
		if !sameSQL {
			if err := v.mayAttach(c, c.Title); err != nil {
				return nil, err
			}
		}
		if v.gone(c.ConnectionID) || sameSQL && sameFilters(old.Filters, c.Filters) {
			continue
		}
		if err := charts.CheckTargets(ctx, s.Connections, c.ConnectionID, c.SQL, c.Filters); err != nil {
			if errors.Is(err, charts.ErrNoConnection) {
				err = ErrNoConnection
			}
			return nil, err
		}
	}
	return list, nil
}

// GetContextAttachment opens what's attached to an entry, or what a suggestion
// would attach.
func (s *Service) GetContextAttachment(ctx context.Context, req *connect.Request[glintv1.GetContextAttachmentRequest]) (*connect.Response[glintv1.GetContextAttachmentResponse], error) {
	const action = "get context attachment"
	if (req.Msg.ContextId == "") == (req.Msg.SuggestionId == "") {
		return nil, invalid("Say which entry it's attached to, with context_id, or which suggestion, with suggestion_id.")
	}
	var list []Attachment
	if req.Msg.SuggestionId != "" {
		sug, err := s.suggestion(ctx, req.Msg.SuggestionId)
		if err != nil {
			return nil, fail(action, err)
		}
		list = sug.Attachments
	} else {
		// As GetContext does, AI apps don't get what's archived.
		get := s.getAny
		if auth.FromApp(ctx) {
			get = s.get
		}
		e, err := get(ctx, req.Msg.ContextId)
		if err == nil {
			err = s.Store.fill(ctx, &e)
		}
		if err != nil {
			return nil, fail(action, err)
		}
		list = e.Attachments
	}
	i := slices.IndexFunc(list, func(a Attachment) bool { return a.ID == req.Msg.Id })
	if i < 0 {
		return nil, auth.Tell(connect.CodeNotFound, "This isn't attached any more. Open the entry again to see what is.")
	}
	v, err := s.viewer(ctx)
	if err != nil {
		return nil, fail(action, err)
	}
	opened, err := s.opened(ctx, v, list[i])
	if err != nil {
		return nil, fail(action, err)
	}
	uploads, err := s.Images.Uploads(ctx)
	if err != nil {
		return nil, fail(action, err)
	}
	return connect.NewResponse(&glintv1.GetContextAttachmentResponse{
		Attachment:   opened,
		Connections:  v.connections([]Entry{{Content: Content{Attachments: list[i : i+1]}}}),
		ImageUploads: uploads,
	}), nil
}
