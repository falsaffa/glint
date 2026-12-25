package documents

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/jackc/pgx/v5"
	"google.golang.org/protobuf/proto"

	"github.com/falsaffa/glint/backend/internal/access"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/charts"
)

var (
	// ErrLinkGone means a link card points to an item that was deleted while
	// the document was saved.
	ErrLinkGone = errors.New("link card's item is gone")
	// ErrLinkDenied means a new link card points to an item the user can't open.
	ErrLinkDenied = errors.New("can't open the link card's item")
)

// The states of a link card's item, for the person reading it.
const (
	TargetOpen     = "open"
	TargetNoAccess = "no_access"
	TargetDeleted  = "deleted"
)

// Target is what someone may see of a link card's item. Only an item they
// can open has its name and the rest.
type Target struct {
	State       string
	Name        string
	Description string
	FolderName  string // empty when it was shared with them on its own
	ChartType   string
	// For a chart, to show it: its config as JSON, its filters, and its
	// connection. Never its SQL.
	Config       string
	Filters      []charts.Filter
	ConnectionID string // empty if it was deleted
}

// targetQueries read a link card's item, whoever can see it. They're safe to
// put in SQL.
var targetQueries = map[string]string{
	LinkChart:     `SELECT i.folder_id, i.name, i.description, coalesce(i.config->>'type', ''), f.name FROM charts i JOIN folders f ON f.id = i.folder_id WHERE i.id = $1`,
	LinkDashboard: `SELECT i.folder_id, i.name, i.description, '', f.name FROM dashboards i JOIN folders f ON f.id = i.folder_id WHERE i.id = $1`,
	LinkDocument:  `SELECT i.folder_id, i.name, i.description, '', f.name FROM documents i JOIN folders f ON f.id = i.folder_id WHERE i.id = $1`,
}

// Targets returns what the user may see of each link card's item, by block id.
// Someone who can't open an item learns only that it exists.
func (s *Store) Targets(ctx context.Context, blocks []Block) (map[string]Target, error) {
	out := map[string]Target{}
	user := auth.CurrentUser(ctx)
	for _, b := range blocks {
		if b.Kind != LinkBlock {
			continue
		}
		if b.Link.TargetID == "" {
			out[b.ID] = Target{State: TargetDeleted}
			continue
		}
		var (
			t        Target
			folderID string
			folder   string
		)
		err := s.pool.QueryRow(ctx, targetQueries[b.Link.Kind], b.Link.TargetID).Scan(&folderID, &t.Name, &t.Description, &t.ChartType, &folder)
		if errors.Is(err, pgx.ErrNoRows) {
			out[b.ID] = Target{State: TargetDeleted}
			continue
		}
		if err != nil {
			return nil, err
		}
		level, folderLevel, err := access.Item(ctx, s.pool, user, linkKinds[b.Link.Kind], b.Link.TargetID, folderID)
		if err != nil {
			return nil, err
		}
		if level == access.None {
			out[b.ID] = Target{State: TargetNoAccess}
			continue
		}
		t.State = TargetOpen
		if folderLevel > access.None {
			t.FolderName = folder
		}
		if b.Link.Kind == LinkChart {
			var list []byte
			err := s.pool.QueryRow(ctx, `SELECT config::text, filters, coalesce(connection_id::text, '') FROM charts WHERE id = $1`, b.Link.TargetID).
				Scan(&t.Config, &list, &t.ConnectionID)
			if err == nil {
				err = json.Unmarshal(list, &t.Filters)
			}
			if err != nil {
				return nil, err
			}
		}
		out[b.ID] = t
	}
	return out, nil
}

// checkLinks refuses link cards the user couldn't have made: one to an item
// they can't open, unless it was already in the document, and one to an item
// that's gone, unless the document already had such a card. old is the
// document as saved, or nil for a new one.
//
// It also checks the values a link to a chart is shown with against the
// chart's filters as they are now, when they're new or changed. Someone who
// can't open the chart wasn't sent its values, so a card of theirs that
// comes back without any keeps the values it had.
func (s *Store) checkLinks(ctx context.Context, old *Document, in Input) error {
	had := map[pointsTo]int{}
	before := map[string]Link{}
	if old != nil {
		for _, b := range old.Blocks {
			if b.Kind == LinkBlock {
				had[b.Link.to()]++
				before[b.ID] = b.Link
			}
		}
	}
	user := auth.CurrentUser(ctx)
	for i := range in.Blocks {
		b := &in.Blocks[i]
		if b.Kind != LinkBlock {
			continue
		}
		if had[b.Link.to()] > 0 {
			had[b.Link.to()]--
		} else {
			if b.Link.TargetID == "" {
				return ErrLinkGone
			}
			err := access.CanOpen(ctx, s.pool, user, linkKinds[b.Link.Kind], b.Link.TargetID)
			if errors.Is(err, access.ErrNotFound) {
				return ErrLinkDenied
			}
			if err != nil {
				return err
			}
		}
		if b.Link.Kind != LinkChart {
			continue
		}
		was, kept := before[b.ID]
		kept = kept && was.to() == b.Link.to()
		if kept && sameValues(was.FixedValues, b.Link.FixedValues) {
			b.Link.FixedValues = was.FixedValues
			continue
		}
		list, open, err := s.linkedFilters(ctx, user, b.Link.TargetID)
		if err != nil {
			return err
		}
		if !open {
			switch {
			case kept && len(b.Link.FixedValues) == 0:
				b.Link.FixedValues = was.FixedValues
				continue
			case len(b.Link.FixedValues) == 0:
				continue
			}
			return ErrLinkDenied
		}
		fixed, err := checkFixed(fixedToProto(b.Link.FixedValues), list)
		if err != nil {
			return about("A linked chart", err)
		}
		b.Link.FixedValues = fixed
	}
	return nil
}

// linkedFilters returns a saved chart's filters, if the user can open it.
func (s *Store) linkedFilters(ctx context.Context, user auth.User, chartID string) ([]charts.Filter, bool, error) {
	if chartID == "" {
		return nil, false, nil
	}
	err := access.CanOpen(ctx, s.pool, user, access.Chart, chartID)
	if errors.Is(err, access.ErrNotFound) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	var data []byte
	if err := s.pool.QueryRow(ctx, `SELECT filters FROM charts WHERE id = $1`, chartID).Scan(&data); err != nil {
		return nil, false, err
	}
	var list []charts.Filter
	return list, true, json.Unmarshal(data, &list)
}

// sameValues reports whether two lists of fixed values say the same, however
// their JSON is spaced or ordered.
func sameValues(a, b []FixedValue) bool {
	x, y := fixedToProto(a), fixedToProto(b)
	if len(x) != len(y) || len(a) != len(b) {
		return false
	}
	for i := range x {
		if !proto.Equal(x[i], y[i]) {
			return false
		}
	}
	return true
}
