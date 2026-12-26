package contexts

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/access"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/images"
	"github.com/falsaffa/glint/backend/internal/notify"
)

const (
	// maxOpen is the most suggestions one person can have waiting.
	maxOpen = 100
	// maxOwn is how many of their own people see, decided ones too.
	maxOwn = 50
	// maxDetail is the most characters of a reason in a notification.
	maxDetail = 200
)

var (
	ErrNoSuggestion = errors.New("no such suggestion")
	// ErrDecided means a suggestion isn't waiting for an admin any more.
	ErrDecided = errors.New("suggestion was decided")
	// ErrTooMany means the user has too many suggestions waiting.
	ErrTooMany = errors.New("too many suggestions")
)

// SuggestionKind is what a suggestion would do.
type SuggestionKind string

const (
	Add    SuggestionKind = "add"
	Change SuggestionKind = "change"
	Remove SuggestionKind = "remove"
)

// Suggestion is what someone thinks the organization's context should say.
type Suggestion struct {
	ID   string
	Kind SuggestionKind
	// EntryID is empty for a new entry that isn't approved.
	EntryID string
	// Version is what it was made from. 0 for a new entry.
	Version int64
	// FromID is the suggester's own entry that it came from, or empty.
	FromID string
	// Content is empty for a removal, except for its type and name.
	Content
	Reason      string
	App         string
	SuggesterID string
	SuggestedBy string // a name, or empty if they're gone
	SuggestedAt time.Time
	Status      string
	Answer      string
	DecidedBy   string // a name, or empty if they're gone, or nobody has decided
	DecidedAt   *time.Time
	DecidedApp  string // the AI app it was decided through, or empty
}

// readSuggestions reads them without what their attachments hold, and
// readFullSuggestions with it.
var (
	readSuggestions     = selectSuggestions(withoutHeld("s.content"))
	readFullSuggestions = selectSuggestions("s.content")
)

func selectSuggestions(content string) string {
	return `
	SELECT s.id::text, s.kind, coalesce(s.entry_id::text, ''), coalesce(s.version, 0), ` + content + `,
		coalesce(e.type, ''), coalesce(e.name, ''), s.reason, s.app, coalesce(s.from_entry_id::text, ''),
		coalesce(s.suggested_by::text, ''), coalesce(u.name, ''), s.suggested_at, s.status, s.answer, coalesce(d.name, ''), s.decided_at, s.decided_app
	FROM context_suggestions s
	LEFT JOIN context_entries e ON e.id = s.entry_id
	LEFT JOIN users u ON u.id = s.suggested_by
	LEFT JOIN users d ON d.id = s.decided_by`
}

func scanSuggestion(row pgx.CollectableRow) (Suggestion, error) {
	var (
		s       Suggestion
		content []byte
		current Content
	)
	if err := row.Scan(&s.ID, &s.Kind, &s.EntryID, &s.Version, &content, &current.Type, &current.Name, &s.Reason, &s.App, &s.FromID,
		&s.SuggesterID, &s.SuggestedBy, &s.SuggestedAt, &s.Status, &s.Answer, &s.DecidedBy, &s.DecidedAt, &s.DecidedApp); err != nil {
		return s, err
	}
	if content == nil {
		s.Content = current
		return s, nil
	}
	return s, json.Unmarshal(content, &s.Content)
}

// OpenSuggestions returns those waiting for an admin, the oldest first.
func (s *Store) OpenSuggestions(ctx context.Context) ([]Suggestion, error) {
	rows, err := s.pool.Query(ctx, readSuggestions+` WHERE s.status = 'open' ORDER BY s.suggested_at, s.id`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, scanSuggestion)
}

// SuggestionsBy returns someone's own, the latest first.
func (s *Store) SuggestionsBy(ctx context.Context, userID string) ([]Suggestion, error) {
	rows, err := s.pool.Query(ctx, readSuggestions+` WHERE s.suggested_by = $1 AND s.status <> 'withdrawn' ORDER BY s.suggested_at DESC, s.id LIMIT $2`, userID, maxOwn)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, scanSuggestion)
}

// Suggestion returns one.
func (s *Store) Suggestion(ctx context.Context, id string) (Suggestion, error) {
	return readSuggestion(ctx, s.pool, id, "")
}

func readSuggestion(ctx context.Context, q access.Querier, id, lock string) (Suggestion, error) {
	rows, err := q.Query(ctx, readFullSuggestions+` WHERE s.id = $1`+lock, id)
	if err != nil {
		return Suggestion{}, err
	}
	out, err := pgx.CollectExactlyOneRow(rows, scanSuggestion)
	if errors.Is(err, pgx.ErrNoRows) {
		err = ErrNoSuggestion
	}
	return out, err
}

// takeOpen locks a suggestion that waits for an admin, to decide on it.
func takeOpen(ctx context.Context, tx pgx.Tx, id string) (Suggestion, error) {
	out, err := readSuggestion(ctx, tx, id, " FOR UPDATE OF s")
	if err == nil && out.Status != "open" {
		err = ErrDecided
	}
	return out, err
}

// Suggest saves a suggestion, and tells the admins. An earlier one of theirs
// about the same thing that's still waiting is withdrawn, which it reports.
// name is what the entry is called now, or would be.
func (s *Store) Suggest(ctx context.Context, by notify.Actor, sug Suggestion, name string) (id string, replaced bool, err error) {
	err = s.locked(ctx, func(tx pgx.Tx) error {
		var content *string
		if sug.Kind != Remove {
			if err := checkNames(ctx, tx, "", sug.EntryID, sug.Content); err != nil {
				return err
			}
			text, err := json.Marshal(sug.Content)
			if err != nil {
				return err
			}
			content = new(string)
			*content = string(text)
		}
		if sug.EntryID != "" {
			if err := lockVersion(ctx, tx, "", sug.EntryID, sug.Version); err != nil {
				return err
			}
		}
		rows, err := tx.Query(ctx, readSuggestions+` WHERE s.suggested_by = $1 AND s.status = 'open'`, by.ID)
		if err != nil {
			return err
		}
		waiting, err := pgx.CollectRows(rows, scanSuggestion)
		if err != nil {
			return err
		}
		var old []string
		for _, w := range waiting {
			if w.EntryID == sug.EntryID && (sug.EntryID != "" || sameName(w.Name) == sameName(sug.Name)) {
				old = append(old, w.ID)
			}
		}
		if len(waiting)-len(old) >= maxOpen {
			return ErrTooMany
		}
		replaced = len(old) > 0
		if _, err := tx.Exec(ctx, `UPDATE context_suggestions SET status = 'withdrawn', decided_at = now() WHERE id = ANY($1::uuid[])`, notNil(old)); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, `
			INSERT INTO context_suggestions (kind, entry_id, version, content, reason, app, suggested_by, from_entry_id)
			VALUES ($1, nullif($2, '')::uuid, nullif($3, 0), $4::jsonb, $5, $6, $7, nullif($8, '')::uuid) RETURNING id::text`,
			sug.Kind, sug.EntryID, sug.Version, content, sug.Reason, sug.App, by.ID, sug.FromID).Scan(&id); err != nil {
			return err
		}
		if err := images.Keep(ctx, tx, "", id, sug.imageIDs()); err != nil {
			return err
		}
		what := map[SuggestionKind]string{Add: "adding", Change: "a change to", Remove: "archiving"}[sug.Kind]
		toDo := map[SuggestionKind]string{Add: "To add it", Change: "To change it", Remove: "To archive it"}[sug.Kind]
		if err := record(ctx, tx, glintv1.AuditAction_AUDIT_ACTION_CONTEXT_SUGGESTED, aboutEntry(sug.EntryID, name), "", toDo); err != nil {
			return err
		}
		return notify.Admins(ctx, tx, by, notify.Event{
			Title:  fmt.Sprintf("%s suggested %s %s", by.Name, what, name),
			Detail: shorten(sug.Reason),
			Target: notify.Target{Kind: notify.Suggestion, ID: id},
		})
	})
	return id, replaced, err
}

// Approve does what a suggestion says, with content in place of its own, and
// tells whoever made it. version is what the entry was when the admin looked,
// or 0 for a new one. app is the AI app they approved it through, which every
// admin is told, or empty for the website. It returns the entry's ID.
func (s *Store) Approve(ctx context.Context, by notify.Actor, app, id string, version int64, content Content, edited bool) (entryID string, err error) {
	err = s.locked(ctx, func(tx pgx.Tx) error {
		sug, err := takeOpen(ctx, tx, id)
		if err != nil {
			return err
		}
		as := saving{userID: by.ID, actor: by, reason: sug.Reason, suggestedBy: sug.SuggesterID, app: sug.App, approvedApp: app, detail: sug.from()}
		title, target := "", notify.Target{Kind: notify.Context}
		switch sug.Kind {
		case Add:
			if entryID, err = create(ctx, tx, as, content); err != nil {
				return err
			}
			if err := record(ctx, tx, glintv1.AuditAction_AUDIT_ACTION_CONTENT_CREATED, aboutEntry(entryID, content.Name), sug.SuggesterID, as.detail); err != nil {
				return err
			}
			title, target.ID = "added "+content.Name+", which you suggested", entryID
		case Change:
			if err := update(ctx, tx, as, sug.EntryID, version, content); err != nil {
				return err
			}
			entryID = sug.EntryID
			title, target.ID = "approved your change to "+content.Name, entryID
		case Remove:
			if err := lockVersion(ctx, tx, "", sug.EntryID, version); err != nil {
				return err
			}
			if err := archive(ctx, tx, as, sug.EntryID, &sug); err != nil {
				return err
			}
			entryID = sug.EntryID
			title, target.ID = "archived "+sug.Name+", as you suggested", entryID
		}
		if _, err := tx.Exec(ctx, `
			UPDATE context_suggestions SET status = 'approved', entry_id = $2, decided_by = $3, decided_app = $4, decided_at = now() WHERE id = $1`,
			id, entryID, by.ID, app); err != nil {
			return err
		}
		var details []string
		if edited {
			details = append(details, "With some changes.")
		}
		if sug.FromID != "" {
			archived, err := archiveShared(ctx, tx, by.ID, sug.SuggesterID, sug.FromID)
			if err != nil {
				return err
			}
			if archived {
				details = append(details, ownRemoved)
			}
		}
		if app != "" {
			if err := tellAdmins(ctx, tx, by, app, sug, content.Name, edited, target); err != nil {
				return err
			}
		}
		return notify.One(ctx, tx, by, sug.SuggesterID, notify.Event{Title: by.Name + " " + title, Detail: strings.Join(details, " "), Target: target})
	})
	return entryID, err
}

// tellAdmins tells every admin of an approval through an AI app, so that one
// nobody meant is noticed. That includes whoever approved it. Whoever made the
// suggestion is told of it as theirs instead.
func tellAdmins(ctx context.Context, tx pgx.Tx, by notify.Actor, app string, sug Suggestion, name string, edited bool, target notify.Target) error {
	except := sug.SuggesterID
	if except == by.ID {
		except = ""
	}
	what := map[SuggestionKind]string{Add: "adding ", Change: "a change to ", Remove: "archiving "}[sug.Kind]
	detail := sug.from() + "."
	if edited {
		detail += " With some changes."
	}
	return notify.EveryAdmin(ctx, tx, except, notify.Event{
		Title: fmt.Sprintf("%s approved %s%s through %s", by.Name, what, name, app), Detail: detail, Target: target,
	})
}

// Decline turns a suggestion down, and tells whoever made it why. app is the AI
// app it was declined through, or empty for the website.
func (s *Store) Decline(ctx context.Context, by notify.Actor, app, id, answer string) error {
	return s.locked(ctx, func(tx pgx.Tx) error {
		sug, err := takeOpen(ctx, tx, id)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `
			UPDATE context_suggestions SET status = 'declined', answer = $2, decided_by = $3, decided_app = $4, decided_at = now() WHERE id = $1`,
			id, answer, by.ID, app); err != nil {
			return err
		}
		if err := record(ctx, tx, glintv1.AuditAction_AUDIT_ACTION_CONTEXT_SUGGESTION_DECLINED, aboutEntry(sug.EntryID, sug.Name), sug.SuggesterID, sug.from()); err != nil {
			return err
		}
		return notify.One(ctx, tx, by, sug.SuggesterID, notify.Event{
			Title:  fmt.Sprintf("%s declined your suggestion about %s", by.Name, sug.Name),
			Detail: shorten(answer),
			Target: notify.Target{Kind: notify.Suggestion, ID: id},
		})
	})
}

// Withdraw takes back someone's own suggestion.
func (s *Store) Withdraw(ctx context.Context, userID, id string) error {
	return s.locked(ctx, func(tx pgx.Tx) error {
		sug, err := takeOpen(ctx, tx, id)
		if errors.Is(err, ErrDecided) && sug.SuggesterID == userID {
			return err
		}
		if err == nil && sug.SuggesterID != userID {
			err = ErrNoSuggestion
		}
		if err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, `UPDATE context_suggestions SET status = 'withdrawn', decided_at = now() WHERE id = $1`, id); err != nil {
			return err
		}
		return record(ctx, tx, glintv1.AuditAction_AUDIT_ACTION_CONTEXT_SUGGESTION_WITHDRAWN, aboutEntry(sug.EntryID, sug.Name), "")
	})
}

// using is a chart, and the SQL it has.
type using struct {
	// Kind is "chart", "dashboard", or "context", and ID is that one's.
	Kind, ID string
	// Name is the chart's, and Dashboard that of the dashboard it's on.
	Name, Dashboard string
	// Entry is the name of the one it's attached to.
	Entry    string
	folderID string
	SQL      string
}

// ChartsOn returns every chart on a connection, for whoever is looking.
// visible says whether they can open it.
func (s *Store) ChartsOn(ctx context.Context, connectionID string, each func(chart using, visible bool)) error {
	user := auth.CurrentUser(ctx)
	folders, err := access.Levels(ctx, s.pool, user)
	if err != nil {
		return err
	}
	granted := map[string]map[string]access.Level{}
	for _, kind := range []access.Kind{access.Chart, access.Dashboard} {
		if granted[string(kind)], err = access.GrantedItems(ctx, s.pool, user, kind); err != nil {
			return err
		}
	}
	rows, err := s.pool.Query(ctx, `
		SELECT 'chart', id::text, name, '', '', folder_id::text, sql FROM charts WHERE connection_id = $1
		UNION ALL
		SELECT 'dashboard', d.id::text, c.title, d.name, '', d.folder_id::text, c.sql
			FROM dashboard_charts c JOIN dashboards d ON d.id = c.dashboard_id WHERE c.connection_id = $1
		UNION ALL
		SELECT 'context', e.id::text, e.name, '', '', '', c.sql
			FROM context_charts c JOIN context_entries e ON e.id = c.entry_id WHERE c.connection_id = $1 AND e.owner_id IS NULL AND e.archived_at IS NULL
		UNION ALL
		SELECT 'context', e.id::text, coalesce(nullif(c->>'title', ''), a.name), CASE a.kind WHEN 'chart' THEN '' ELSE a.name END, e.name, '', c->>'sql'
			FROM context_attachments a JOIN context_entries e ON e.id = a.entry_id, jsonb_array_elements(a.content->'charts') c
			WHERE a.connection_ids @> ARRAY[$1::uuid::text] AND c->>'connectionId' = $1::uuid::text AND e.owner_id IS NULL AND e.archived_at IS NULL
		ORDER BY 1, 5, 4, 3, 2`, connectionID)
	if err != nil {
		return err
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (using, error) {
		var u using
		err := row.Scan(&u.Kind, &u.ID, &u.Name, &u.Dashboard, &u.Entry, &u.folderID, &u.SQL)
		return u, err
	})
	for _, u := range list {
		each(u, u.Kind == "context" || max(folders[u.folderID], granted[u.Kind][u.ID]) >= access.Viewer)
	}
	return err
}

// shorten cuts text to what fits in a notification.
func shorten(text string) string {
	text = strings.Join(strings.Fields(text), " ")
	if runes := []rune(text); len(runes) > maxDetail {
		return strings.TrimSpace(string(runes[:maxDetail])) + "…"
	}
	return text
}

// same says whether two entries say the same.
func (c Content) same(o Content) bool {
	return c.Type == o.Type && c.Name == o.Name && c.Meaning == o.Meaning && c.Everywhere == o.Everywhere &&
		slices.Equal(c.OtherNames, o.OtherNames) && slices.Equal(c.Connections, o.Connections) &&
		slices.Equal(c.Segments, o.Segments) && slices.Equal(c.Tables, o.Tables) &&
		slices.EqualFunc(c.Attachments, o.Attachments, Attachment.same) &&
		slices.EqualFunc(c.Charts, o.Charts, func(a, b Chart) bool {
			return a.ConnectionID == b.ConnectionID && a.SQL == b.SQL && a.AddsUp == b.AddsUp && sameJSON(a.Config, b.Config) && sameFilters(a.Filters, b.Filters)
		})
}
