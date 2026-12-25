package documents

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"

	"github.com/falsaffa/glint/backend/internal/access"
	"github.com/falsaffa/glint/backend/internal/auth"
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
		out[b.ID] = t
	}
	return out, nil
}

// checkLinks refuses link cards the user couldn't have made: one to an item
// they can't open, unless it was already in the document, and one to an item
// that's gone, unless the document already had such a card. old is the
// document as saved, or nil for a new one.
func (s *Store) checkLinks(ctx context.Context, old *Document, in Input) error {
	had := map[Link]int{}
	if old != nil {
		for _, b := range old.Blocks {
			if b.Kind == LinkBlock {
				had[b.Link]++
			}
		}
	}
	user := auth.CurrentUser(ctx)
	for _, b := range in.Blocks {
		if b.Kind != LinkBlock {
			continue
		}
		if had[b.Link] > 0 {
			had[b.Link]--
			continue
		}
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
	return nil
}
