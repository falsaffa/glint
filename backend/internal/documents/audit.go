package documents

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/falsaffa/glint/backend/internal/audit"
	"github.com/falsaffa/glint/backend/internal/folders"
)

func (d Document) target() audit.Target {
	return audit.Target{Kind: audit.Document, ID: d.ID, Name: d.Name}
}

// same compares by what would be saved.
func same(a, b any) bool {
	x, errX := json.Marshal(a)
	y, errY := json.Marshal(b)
	return errX == nil && errY == nil && string(x) == string(y)
}

// recordChange records what changed about a document: which charts were
// added, removed, and changed, its tags, and which other parts. What its text
// and charts hold isn't kept, as for a dashboard.
func recordChange(ctx context.Context, tx pgx.Tx, before, after Document) error {
	change := folders.ContentChange{Name: before.Name, FolderID: before.FolderID, NewFolderID: after.FolderID}
	was := map[string]Chart{}
	for _, c := range before.Charts() {
		was[c.ID] = c
	}
	edited := 0
	for _, c := range after.Charts() {
		old, ok := was[c.ID]
		if !ok {
			change.Changes = append(change.Changes, audit.Change{What: "Chart", After: c.Title})
			continue
		}
		delete(was, c.ID)
		if old.Title != c.Title {
			change.Changes = append(change.Changes, audit.Change{What: "Chart", Before: old.Title, After: c.Title})
		}
		old.Title = c.Title
		if !same(old, c) {
			edited++
			change.Parts = append(change.Parts, "“"+c.Title+"”")
		}
	}
	for _, c := range before.Charts() {
		if _, gone := was[c.ID]; gone {
			change.Changes = append(change.Changes, audit.Change{What: "Chart", Before: c.Title})
		}
	}
	if edited > 5 {
		change.Parts = append(change.Parts[:len(change.Parts)-edited], "many of its charts")
	}

	// Images, by their descriptions, which may say little.
	hadImage := map[string]Image{}
	for _, img := range before.Images() {
		hadImage[img.ID] = img
	}
	for _, img := range after.Images() {
		old, ok := hadImage[img.ID]
		if !ok {
			change.Changes = append(change.Changes, audit.Change{What: "Image", After: imageName(img)})
			continue
		}
		delete(hadImage, img.ID)
		if old.Description != img.Description || old.Caption != img.Caption {
			change.Parts = append(change.Parts, "“"+imageName(img)+"”")
		}
	}
	for _, img := range before.Images() {
		if _, gone := hadImage[img.ID]; gone {
			change.Changes = append(change.Changes, audit.Change{What: "Image", Before: imageName(img)})
		}
	}

	// The rest of the body: its text, its links, and how its rows are laid out.
	var textBefore, textAfter, linksBefore, linksAfter, layoutBefore, layoutAfter []any
	for _, side := range []struct {
		d                    Document
		text, links, layouts *[]any
	}{{before, &textBefore, &linksBefore, &layoutBefore}, {after, &textAfter, &linksAfter, &layoutAfter}} {
		for _, b := range side.d.Blocks {
			switch b.Kind {
			case TextBlock:
				*side.text = append(*side.text, b.Markdown)
			case TableBlock:
				*side.text = append(*side.text, b.Table)
			case LinkBlock:
				*side.links = append(*side.links, b.Link)
			}
			ids := []string{}
			for _, f := range b.Row.Figures {
				switch {
				case f.Chart != nil:
					ids = append(ids, f.Chart.ID)
				case f.Image != nil:
					ids = append(ids, f.Image.ID)
				}
			}
			*side.layouts = append(*side.layouts, []any{b.ID, b.Row.Height, b.Row.Split, b.Row.Wide, ids})
		}
	}
	if !same(textBefore, textAfter) {
		change.Parts = append(change.Parts, "text")
	}
	if !same(linksBefore, linksAfter) {
		change.Parts = append(change.Parts, "links")
	}
	if !same(layoutBefore, layoutAfter) {
		change.Parts = append(change.Parts, "layout")
	}
	if before.Description != after.Description {
		change.Parts = append(change.Parts, "description")
	}
	change.Changes = append(change.Changes, audit.Changed(audit.Change{
		What: "Tags", Before: strings.Join(before.Tags, ", "), After: strings.Join(after.Tags, ", "),
	})...)
	return folders.RecordChange(ctx, tx, after.target(), change)
}

// imageName is how the audit log names an image.
func imageName(img Image) string {
	if img.Description == "" {
		return "An image"
	}
	return img.Description
}
