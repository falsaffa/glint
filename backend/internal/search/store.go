package search

import (
	"cmp"
	"context"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/access"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/folders"
)

// MaxResults is how many results a search returns.
const MaxResults = 50

// ErrNotFound means the item doesn't exist, or the user can't see it.
var ErrNotFound = errors.New("no such item")

// Creator is someone who created an item.
type Creator struct {
	ID, Name, Email string
}

// item is something the user can see.
type item struct {
	Kind        glintv1.SearchKind
	ID          string
	Name        string
	Description string
	ChartType   string
	Contents    []string
	Texts       []string // Markdown
	Tags        []string
	Path        []string // the names of the folders it's in, from the top
	Creator     Creator  // empty if they're gone
	UpdatedAt   time.Time
}

// Result is an item, and how it matched what was typed, if anything was.
type Result struct {
	item
	match match
}

// Query is what to search for. Empty fields don't narrow it.
type Query struct {
	Text      string
	Kinds     []glintv1.SearchKind
	CreatedBy string
	// Tags are those a document must all have, whatever their case.
	Tags []string
}

// Store reads items from the Glint database, for the signed-in user.
type Store struct {
	pool    *pgxpool.Pool
	folders *folders.Store
}

func NewStore(pool *pgxpool.Pool) *Store {
	return &Store{pool: pool, folders: folders.NewStore(pool)}
}

// only narrows which items to read. Empty fields don't.
type only struct {
	kinds     []glintv1.SearchKind
	createdBy string
	ids       []string
}

// visible reads the items the user can see. It's the only way to them, so this
// is the only access check that searching needs.
func (s *Store) visible(ctx context.Context, only only) ([]item, error) {
	user := auth.CurrentUser(ctx)
	list, err := s.folders.List(ctx)
	if err != nil {
		return nil, err
	}
	byID := make(map[string]folders.Folder, len(list))
	var open []string
	for _, f := range list {
		byID[f.ID] = f
		// The others only show the way to these.
		if f.Level >= access.Viewer {
			open = append(open, f.ID)
		}
	}
	paths := map[string][]string{"": nil}
	var pathOf func(id string) []string
	pathOf = func(id string) []string {
		path, ok := paths[id]
		if !ok {
			f := byID[id]
			path = append(slices.Clip(pathOf(f.ParentID)), f.NameFor(user.ID))
			paths[id] = path
		}
		return path
	}

	var out []item
	for _, src := range sources {
		if len(only.kinds) > 0 && !slices.Contains(only.kinds, src.kind) {
			continue
		}
		// Those shared with the user on their own, whatever their folder.
		var granted []string
		if src.shared != "" {
			levels, err := access.GrantedItems(ctx, s.pool, user, src.shared)
			if err != nil {
				return nil, err
			}
			for id := range levels {
				granted = append(granted, id)
			}
		}
		args := []any{open, only.createdBy, only.ids, granted, src.everyone}
		whose := ""
		if src.owned {
			args = append(args, user.ID)
			whose = " AND (i.owner_id IS NULL OR i.owner_id::text = $6)"
		}
		rows, err := s.pool.Query(ctx, `
			SELECT i.id::text, i.name, i.description, coalesce(i.folder_id::text, ''), i.updated_at, i.chart_type, i.contents, i.texts, i.tags,
				coalesce(u.id::text, ''), coalesce(u.name, ''), coalesce(u.email, '')
			FROM (`+src.query+`) i
			LEFT JOIN users u ON u.id = i.created_by
			WHERE ($5 OR i.access_in = ANY($1::uuid[]) OR i.id = ANY($4::uuid[]))
				AND ($2 = '' OR i.created_by::text = $2)
				AND ($3::uuid[] IS NULL OR i.id = ANY($3::uuid[]))`+whose, args...)
		if err != nil {
			return nil, err
		}
		var (
			it       = item{Kind: src.kind}
			folderID string
		)
		_, err = pgx.ForEachRow(rows, []any{
			&it.ID, &it.Name, &it.Description, &folderID, &it.UpdatedAt, &it.ChartType, &it.Contents, &it.Texts, &it.Tags,
			&it.Creator.ID, &it.Creator.Name, &it.Creator.Email,
		}, func() error {
			found := it
			found.Contents, found.Texts, found.Tags = slices.Clone(it.Contents), slices.Clone(it.Texts), slices.Clone(it.Tags)
			// One shared on its own is in a folder the user may not know of.
			if _, known := byID[folderID]; known {
				found.Path = pathOf(folderID)
			}
			if src.kind == glintv1.SearchKind_SEARCH_KIND_FOLDER {
				// A My Folder goes by its owner's name for everyone else.
				found.Name = byID[it.ID].NameFor(user.ID)
			}
			out = append(out, found)
			return nil
		})
		if err != nil {
			return nil, err
		}
	}
	return out, nil
}

// Search returns the best matches the user can see, and how many there are in
// all. Without text, it returns what changed last.
func (s *Store) Search(ctx context.Context, q Query) ([]Result, int, error) {
	typed := split(q.Text)
	if len(typed) == 0 && strings.TrimSpace(q.Text) != "" {
		// Only punctuation, which no name is matched on.
		return nil, 0, nil
	}
	kinds := q.Kinds
	if len(q.Tags) > 0 {
		// Only documents have tags.
		kinds = []glintv1.SearchKind{glintv1.SearchKind_SEARCH_KIND_DOCUMENT}
		if len(q.Kinds) > 0 && !slices.Contains(q.Kinds, kinds[0]) {
			return nil, 0, nil
		}
	}
	items, err := s.visible(ctx, only{kinds: kinds, createdBy: q.CreatedBy})
	if err != nil {
		return nil, 0, err
	}
	items = slices.DeleteFunc(items, func(it item) bool { return !hasTags(it.Tags, q.Tags) })
	results := rank(typed, items)
	return results[:min(len(results), MaxResults)], len(results), nil
}

// rank returns the items that match, the best first. Ties go to what changed last.
func rank(typed []word, items []item) []Result {
	var results []Result
	for _, it := range items {
		r := Result{item: it}
		if len(typed) > 0 {
			t := text{name: it.Name, description: it.Description, contents: it.Contents, texts: it.Texts, tags: it.Tags}
			if n := len(it.Path); n > 0 {
				t.folder = it.Path[n-1]
			}
			var ok bool
			if r.match, ok = matchText(typed, t); !ok {
				continue
			}
		}
		results = append(results, r)
	}
	slices.SortFunc(results, func(a, b Result) int {
		switch {
		case a.match.better(b.match):
			return -1
		case b.match.better(a.match):
			return 1
		}
		return cmp.Or(b.UpdatedAt.Compare(a.UpdatedAt), cmp.Compare(a.Name, b.Name), cmp.Compare(a.ID, b.ID))
	})
	return results
}

// hasTags says whether tags has every one wanted, whatever their case.
func hasTags(tags, wanted []string) bool {
	for _, w := range wanted {
		if !slices.ContainsFunc(tags, func(t string) bool { return strings.EqualFold(t, w) }) {
			return false
		}
	}
	return true
}

// Tag is a tag on documents the user can see.
type Tag struct {
	Name      string // as most of them write it
	Documents int
}

// Tags returns the tags on the documents the user can see, the most used first.
// Those on documents they can't see aren't, since a tag can say what a private
// document is about.
func (s *Store) Tags(ctx context.Context) ([]Tag, error) {
	items, err := s.visible(ctx, only{kinds: []glintv1.SearchKind{glintv1.SearchKind_SEARCH_KIND_DOCUMENT}})
	if err != nil {
		return nil, err
	}
	type count struct {
		documents int
		spellings map[string]int
	}
	counts := map[string]*count{}
	for _, it := range items {
		for _, t := range it.Tags {
			key := strings.ToLower(t)
			c := counts[key]
			if c == nil {
				c = &count{spellings: map[string]int{}}
				counts[key] = c
			}
			c.documents++
			c.spellings[t]++
		}
	}
	out := make([]Tag, 0, len(counts))
	for _, c := range counts {
		name := ""
		for spelling, n := range c.spellings {
			if name == "" || n > c.spellings[name] || n == c.spellings[name] && spelling < name {
				name = spelling
			}
		}
		out = append(out, Tag{Name: name, Documents: c.documents})
	}
	slices.SortFunc(out, func(a, b Tag) int {
		return cmp.Or(cmp.Compare(b.Documents, a.Documents), cmp.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name)), cmp.Compare(a.Name, b.Name))
	})
	return out, nil
}

// Creators returns who created something the user can see, by name.
func (s *Store) Creators(ctx context.Context) ([]Creator, error) {
	items, err := s.visible(ctx, only{})
	if err != nil {
		return nil, err
	}
	seen := map[string]bool{"": true}
	var out []Creator
	for _, it := range items {
		if !seen[it.Creator.ID] {
			seen[it.Creator.ID] = true
			out = append(out, it.Creator)
		}
	}
	slices.SortFunc(out, func(a, b Creator) int {
		return cmp.Or(cmp.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name)), cmp.Compare(a.Email, b.Email), cmp.Compare(a.ID, b.ID))
	})
	return out, nil
}
