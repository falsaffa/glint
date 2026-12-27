package documents

import (
	"errors"
	"fmt"
	"strings"
	"unicode"
	"unicode/utf8"

	"google.golang.org/protobuf/encoding/protojson"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/charts"
	"github.com/falsaffa/glint/backend/internal/connections"
	"github.com/falsaffa/glint/backend/internal/filters"
	"github.com/falsaffa/glint/backend/internal/folders"
	"github.com/falsaffa/glint/backend/internal/images"
)

const (
	// MaxCharts is the most charts a document can hold.
	MaxCharts = 50
	// MaxLinks is the most link cards a document can hold.
	MaxLinks = 50
	// MaxText is how many characters of text a document can hold in all, and
	// MaxTextBlock how many one block can.
	MaxText, MaxTextBlock = 100_000, 20_000
	// MaxCaption is how many characters a chart's, an image's, or a link
	// card's caption can hold, and MaxDescription an image's description.
	MaxCaption, MaxDescription = 1_000, images.MaxDescription
	// MaxTags is how many tags a document can have, and MaxTag how many
	// characters each can.
	MaxTags, MaxTag = 20, 40
	// MinHeight, MaxHeight, and HeightStep are a row's heights, in pixels.
	MinHeight, MaxHeight, HeightStep = 200, 800, 40
	// MinSplit and MaxSplit are the left figure's share of a row, in twelfths.
	MinSplit, MaxSplit = 3, 9
	// MaxFigures is the most a row holds.
	MaxFigures = 2
	// MaxTableRows and MaxTableColumns are the most rows and columns a table
	// has, and MaxCell how many characters each of its cells can hold.
	MaxTableRows, MaxTableColumns, MaxCell = 100, 20, 2_000
)

// CheckInput tidies and checks what a user wants to save, apart from what its
// link cards and filters name.
func CheckInput(in *glintv1.DocumentInput) (Input, error) {
	if in == nil {
		return Input{}, invalid("Send the document to save.")
	}
	name, err := folders.CleanName(in.Name)
	if err != nil {
		return Input{}, err
	}
	description, err := charts.CleanDescription(in.Description)
	if err != nil {
		return Input{}, err
	}
	out := Input{Name: name, Description: description}
	if out.Tags, err = checkTags(in.Tags); err != nil {
		return Input{}, err
	}
	var (
		text, links int
		chartIDs    = map[string]bool{}
		blockIDs    = map[string]bool{}
	)
	for _, b := range in.Blocks {
		if b == nil {
			return Input{}, invalid("Send each of the document's blocks.")
		}
		block := Block{ID: b.Id}
		if b.Id != "" {
			if !validID(b.Id) {
				return Input{}, invalid("A block's id isn't one Glint made. Give a new block no id.")
			}
			if blockIDs[b.Id] {
				return Input{}, invalid("Two blocks in the document have the same id. Give a copy no id.")
			}
			blockIDs[b.Id] = true
		}
		switch content := b.Content.(type) {
		case *glintv1.DocumentBlock_Text:
			markdown := content.Text.GetMarkdown()
			if strings.TrimSpace(markdown) == "" {
				return Input{}, invalid("A text block is empty. Write something in it, or leave it out.")
			}
			n := utf8.RuneCountInString(markdown)
			if n > MaxTextBlock {
				return Input{}, invalid(fmt.Sprintf("A text block can hold at most %d characters. Split it in two.", MaxTextBlock))
			}
			if text += n; text > MaxText {
				return Input{}, invalid(fmt.Sprintf("A document can hold at most %d characters of text.", MaxText))
			}
			block.Kind, block.Markdown = TextBlock, markdown
		case *glintv1.DocumentBlock_Table:
			table, n, err := checkTable(content.Table)
			if err != nil {
				return Input{}, err
			}
			if text += n; text > MaxText {
				return Input{}, invalid(fmt.Sprintf("A document can hold at most %d characters of text.", MaxText))
			}
			block.Kind, block.Table = TableBlock, table
		case *glintv1.DocumentBlock_Link:
			link, err := checkLink(content.Link)
			if err != nil {
				return Input{}, err
			}
			if links++; links > MaxLinks {
				return Input{}, invalid(fmt.Sprintf("A document can hold at most %d link cards.", MaxLinks))
			}
			block.Kind, block.Link = LinkBlock, link
		case *glintv1.DocumentBlock_Row:
			row, err := checkRow(content.Row, chartIDs)
			if err != nil {
				return Input{}, err
			}
			block.Kind, block.Row = RowBlock, row
		default:
			return Input{}, invalid("Each block needs text, a table, a row, or a link card.")
		}
		out.Blocks = append(out.Blocks, block)
	}
	if n := len(chartsOf(out.Blocks)); n > MaxCharts {
		return Input{}, invalid(fmt.Sprintf("A document can hold at most %d charts.", MaxCharts))
	}
	return out, nil
}

// checkTags tidies a document's tags. Tags that differ only in case are one,
// kept as it was first written.
func checkTags(in []string) ([]string, error) {
	var out []string
	seen := map[string]bool{}
	for _, t := range in {
		tag := strings.Join(strings.Fields(t), " ")
		switch {
		case tag == "":
			return nil, invalid("A tag is empty. Leave it out.")
		case utf8.RuneCountInString(tag) > MaxTag:
			return nil, invalid(fmt.Sprintf("Use tags of at most %d characters.", MaxTag))
		case strings.ContainsFunc(tag, unicode.IsControl):
			return nil, invalid("Use tags without control characters.")
		}
		key := strings.ToLower(tag)
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, tag)
	}
	if len(out) > MaxTags {
		return nil, invalid(fmt.Sprintf("A document can have at most %d tags.", MaxTags))
	}
	return out, nil
}

var linkKindsFromProto = map[glintv1.LinkKind]string{
	glintv1.LinkKind_LINK_KIND_CHART:     LinkChart,
	glintv1.LinkKind_LINK_KIND_DASHBOARD: LinkDashboard,
	glintv1.LinkKind_LINK_KIND_DOCUMENT:  LinkDocument,
}

func checkLink(l *glintv1.LinkCard) (Link, error) {
	kind, ok := linkKindsFromProto[l.GetKind()]
	switch {
	case !ok:
		return Link{}, invalid("Say whether each link card points to a chart, a dashboard, or a document.")
	case l.TargetId != "" && !validID(l.TargetId):
		return Link{}, fail("check link card", ErrLinkDenied)
	case kind != LinkChart && len(l.FixedValues) > 0:
		return Link{}, invalid("Only a link to a chart has values for filters. Leave them out.")
	}
	caption, err := checkCaption(l.Caption)
	if err != nil {
		return Link{}, err
	}
	// The values are checked against the chart's filters once it's found.
	var fixed []FixedValue
	for _, v := range l.FixedValues {
		if v.GetValue().GetValue() == nil {
			return Link{}, invalid("A linked chart has a filter without a value. Give it one, or leave the value out.")
		}
		data, err := protojson.Marshal(&glintv1.FilterValue{Value: v.Value.Value})
		if err != nil {
			return Link{}, err
		}
		fixed = append(fixed, FixedValue{FilterID: v.FilterId, Value: data})
	}
	return Link{Kind: kind, TargetID: l.TargetId, FixedValues: fixed, Caption: caption}, nil
}

var alignsFromProto = map[glintv1.TableAlign]string{
	glintv1.TableAlign_TABLE_ALIGN_UNSPECIFIED: "",
	glintv1.TableAlign_TABLE_ALIGN_LEFT:        AlignLeft,
	glintv1.TableAlign_TABLE_ALIGN_CENTER:      AlignCenter,
	glintv1.TableAlign_TABLE_ALIGN_RIGHT:       AlignRight,
}

// checkTable checks a table, and says how many characters of text it holds.
// Every row has as many cells as the first.
func checkTable(t *glintv1.DocumentTable) (Table, int, error) {
	rows := t.GetRows()
	switch {
	case len(rows) == 0:
		return Table{}, 0, invalid("A table needs at least one row.")
	case len(rows) > MaxTableRows:
		return Table{}, 0, invalid(fmt.Sprintf("A table can have at most %d rows.", MaxTableRows))
	}
	columns := len(rows[0].GetCells())
	switch {
	case columns == 0:
		return Table{}, 0, invalid("A table needs at least one column.")
	case columns > MaxTableColumns:
		return Table{}, 0, invalid(fmt.Sprintf("A table can have at most %d columns.", MaxTableColumns))
	}
	out := Table{HeaderRow: t.HeaderRow, HeaderColumn: t.HeaderColumn}
	text := 0
	for _, r := range rows {
		if len(r.GetCells()) != columns {
			return Table{}, 0, invalid("Each of a table's rows needs as many cells as the others.")
		}
		row := TableRow{}
		for _, c := range r.Cells {
			align, ok := alignsFromProto[c.GetAlign()]
			switch {
			case !ok:
				return Table{}, 0, invalid("Line a table cell up on the left, in the center, or on the right.")
			case strings.ContainsFunc(c.GetMarkdown(), unicode.IsControl):
				return Table{}, 0, invalid("A table cell holds one line of text, without control characters.")
			}
			n := utf8.RuneCountInString(c.GetMarkdown())
			if n > MaxCell {
				return Table{}, 0, invalid(fmt.Sprintf("A table cell can hold at most %d characters.", MaxCell))
			}
			text += n
			row.Cells = append(row.Cells, TableCell{Markdown: c.GetMarkdown(), Align: align})
		}
		out.Rows = append(out.Rows, row)
	}
	return out, text, nil
}

func checkRow(r *glintv1.FigureRow, chartIDs map[string]bool) (Row, error) {
	switch {
	case len(r.Figures) == 0:
		return Row{}, invalid("A row is empty. Put a chart or an image in it, or leave it out.")
	case len(r.Figures) > MaxFigures:
		return Row{}, invalid(fmt.Sprintf("A row holds at most %d charts or images.", MaxFigures))
	case r.Split < MinSplit || r.Split > MaxSplit:
		return Row{}, invalid(fmt.Sprintf("Split a row in twelfths, from %d to %d. 6 is half and half.", MinSplit, MaxSplit))
	case r.Height < MinHeight || r.Height > MaxHeight || r.Height%HeightStep != 0:
		return Row{}, invalid(fmt.Sprintf("Make a row %d to %d pixels high, in steps of %d.", MinHeight, MaxHeight, HeightStep))
	}
	row := Row{Height: r.Height, Split: r.Split, Wide: r.Wide}
	for _, f := range r.Figures {
		if img := f.GetImage(); img != nil {
			image, err := checkImage(img)
			if err != nil {
				return Row{}, err
			}
			row.Figures = append(row.Figures, Figure{Image: &image})
			continue
		}
		c := f.GetChart()
		if c == nil {
			return Row{}, invalid("Each figure in a row needs a chart or an image.")
		}
		chart, err := checkChart(c)
		if err != nil {
			return Row{}, err
		}
		if chart.ID != "" {
			if chartIDs[chart.ID] {
				return Row{}, invalid("Two charts in the document have the same id. Give a copy no id.")
			}
			chartIDs[chart.ID] = true
		}
		row.Figures = append(row.Figures, Figure{Chart: &chart})
	}
	return row, nil
}

func checkImage(img *glintv1.DocumentImage) (Image, error) {
	if !validID(img.Id) {
		return Image{}, invalid("An image's id isn't one Glint made. Upload it with UploadDocumentImage, and use the id that returns.")
	}
	description := strings.Join(strings.Fields(img.Description), " ")
	if utf8.RuneCountInString(description) > MaxDescription {
		return Image{}, invalid(fmt.Sprintf("An image's description can hold at most %d characters. Put the rest in its caption.", MaxDescription))
	}
	caption, err := checkCaption(img.Caption)
	if err != nil {
		return Image{}, about("An image", err)
	}
	return Image{ID: img.Id, Description: description, Caption: caption}, nil
}

// checkCaption tidies a chart's, an image's, or a link card's caption.
func checkCaption(text string) (string, error) {
	caption := strings.TrimSpace(text)
	switch {
	case utf8.RuneCountInString(caption) > MaxCaption:
		return "", invalid(fmt.Sprintf("Its caption can hold at most %d characters.", MaxCaption))
	case strings.Contains(caption, "\n\n"):
		return "", invalid("Its caption is one paragraph. Put the rest in the text below it.")
	}
	return caption, nil
}

func checkChart(c *glintv1.DocumentChart) (Chart, error) {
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
	caption, err := checkCaption(c.Caption)
	if err != nil {
		return Chart{}, inChart(err)
	}
	if c.ConnectionId != "" && !validID(c.ConnectionId) {
		return Chart{}, ErrNoConnection
	}
	if err := charts.CheckSQL(c.Query); err != nil {
		return Chart{}, inChart(err)
	}
	if err := charts.CheckConfig(c.Config); err != nil {
		return Chart{}, inChart(err)
	}
	list, err := charts.ReadFilters(c.Filters)
	if err != nil {
		return Chart{}, inChart(err)
	}
	fixed, err := checkFixed(c.FixedValues, list)
	if err != nil {
		return Chart{}, inChart(err)
	}
	return Chart{
		ID: c.Id, Title: title, Description: description, Caption: caption, ConnectionID: c.ConnectionId, SQL: c.Query,
		Config: c.Config, Filters: list, FixedValues: fixed,
	}, nil
}

// checkFixed checks a chart's fixed values against its filters: each names one
// of them, at most once, with a value of its kind. It keeps only the values.
func checkFixed(in []*glintv1.DashboardFilterValue, list []charts.Filter) ([]FixedValue, error) {
	byID := map[string]charts.Filter{}
	for _, f := range list {
		byID[f.ID] = f
	}
	var out []FixedValue
	seen := map[string]bool{}
	for _, v := range in {
		f, ok := byID[v.GetFilterId()]
		switch {
		case !ok:
			return nil, invalid("It has a value for a filter it doesn't have. Leave the value out.")
		case seen[f.ID]:
			return nil, invalid(fmt.Sprintf("It has two values for its filter “%s”.", f.Name))
		case v.Value == nil || v.Value.Value == nil:
			return nil, invalid(fmt.Sprintf("Give its filter “%s” a value, or leave the value out.", f.Name))
		}
		seen[f.ID] = true
		value, err := connections.ValueFromProto(v.Value)
		if err == nil {
			value.Name = f.Name
			err = value.Check()
		}
		var e *filters.Error
		if errors.As(err, &e) {
			return nil, invalid(fmt.Sprintf("Its filter “%s” has a value Glint can't use. %s", f.Name, e.Message))
		}
		if err != nil {
			return nil, err
		}
		if k, has := value.KindOf(); has && k != f.KindOrDate() {
			return nil, invalid(fmt.Sprintf("Its filter “%s” has another kind of value.", f.Name))
		}
		data, err := protojson.Marshal(&glintv1.FilterValue{Value: v.Value.Value})
		if err != nil {
			return nil, err
		}
		out = append(out, FixedValue{FilterID: f.ID, Value: data})
	}
	return out, nil
}

// FixedToProto writes a chart's fixed values for the API.
func FixedToProto(list []FixedValue) []*glintv1.DashboardFilterValue {
	var out []*glintv1.DashboardFilterValue
	for _, v := range list {
		value := &glintv1.FilterValue{}
		if err := protojson.Unmarshal(v.Value, value); err != nil {
			continue
		}
		out = append(out, &glintv1.DashboardFilterValue{FilterId: v.FilterID, Value: value})
	}
	return out
}
