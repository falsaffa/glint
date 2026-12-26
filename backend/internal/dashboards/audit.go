package dashboards

import (
	"context"
	"encoding/json"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/falsaffa/glint/backend/internal/audit"
	"github.com/falsaffa/glint/backend/internal/folders"
)

func (d Dashboard) target() audit.Target {
	return audit.Target{Kind: audit.Dashboard, ID: d.ID, Name: d.Name}
}

// same compares by what would be saved.
func same(a, b any) bool {
	x, errX := json.Marshal(a)
	y, errY := json.Marshal(b)
	return errX == nil && errY == nil && string(x) == string(y)
}

// recordChange records what changed about a dashboard: which charts were
// added, removed, and changed, and which other parts.
func recordChange(ctx context.Context, tx pgx.Tx, before, after Dashboard) error {
	change := folders.ContentChange{Name: before.Name, FolderID: before.FolderID, NewFolderID: after.FolderID}
	var (
		moved, edited bool
		was           = map[string]Chart{}
	)
	for _, c := range before.Charts {
		was[c.ID] = c
	}
	for _, c := range after.Charts {
		old, ok := was[c.ID]
		if !ok {
			change.Changes = append(change.Changes, audit.Change{What: "Chart", After: c.Title})
			continue
		}
		delete(was, c.ID)
		moved = moved || old.Place != c.Place
		if old.Title != c.Title {
			change.Changes = append(change.Changes, audit.Change{What: "Chart", Before: old.Title, After: c.Title})
		}
		old.Place, old.Title = c.Place, c.Title
		// No filters are saved as an empty list or as none.
		if len(old.Filters) == 0 && len(c.Filters) == 0 {
			old.Filters, c.Filters = nil, nil
		}
		if !same(old, c) {
			edited = true
			change.Parts = append(change.Parts, "“"+c.Title+"”")
		}
	}
	for _, c := range before.Charts {
		if _, gone := was[c.ID]; gone {
			change.Changes = append(change.Changes, audit.Change{What: "Chart", Before: c.Title})
		}
	}
	if edited && len(change.Parts) > 5 {
		change.Parts = []string{"many of its charts"}
	}

	texts := func(d Dashboard) (words []Text, places []Place) {
		sorted := slices.Clone(d.Texts)
		slices.SortFunc(sorted, func(a, b Text) int { return strings.Compare(a.ID, b.ID) })
		for _, t := range sorted {
			places = append(places, t.Place)
			t.Place = Place{}
			words = append(words, t)
		}
		return words, places
	}
	wordsBefore, placesBefore := texts(before)
	wordsAfter, placesAfter := texts(after)
	switch {
	case !same(wordsBefore, wordsAfter):
		change.Parts = append(change.Parts, "text")
	case !same(placesBefore, placesAfter):
		moved = true
	}
	if moved {
		change.Parts = append(change.Parts, "layout")
	}
	if (len(before.Filters) > 0 || len(after.Filters) > 0) && !same(before.Filters, after.Filters) {
		change.Parts = append(change.Parts, "filters")
	}
	change.Changes = append(change.Changes, audit.Changed(audit.Change{
		What: "Keep results", Before: before.cacheLabel(), After: after.cacheLabel(),
	})...)
	if before.Description != after.Description {
		change.Parts = append(change.Parts, "description")
	}
	return folders.RecordChange(ctx, tx, after.target(), change)
}
