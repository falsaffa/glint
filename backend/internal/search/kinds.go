// Package search finds what people made in Glint, wherever it is, and keeps
// what each user opened last. It reads what the user can see from the Glint
// database and matches it here, so there is no index to keep up to date. See
// docs/specs/013-search.md.
package search

import (
	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/access"
)

// source is where one kind of item comes from.
type source struct {
	kind glintv1.SearchKind
	// tables are those whose text it searches.
	tables []string
	// query selects every item of this kind, whoever can see it. The store adds
	// the access check around it, so a source can't forget it. Its columns are:
	//
	//	id           uuid
	//	name         text
	//	description  text, or ''
	//	access_in    uuid    the folder whose access it has
	//	folder_id    uuid    the folder it's in, or null at the top
	//	created_by   uuid    may be null
	//	updated_at   timestamptz
	//	chart_type   text, or ''
	//	contents     text[]  titles of what it holds
	//	texts        text[]  Markdown it holds, or a chart's plain text
	//	tags         text[]  a document's tags
	query string
	// recent is its column in recently_opened, if opening it is kept there.
	recent string
	// shared is set for a kind that can be shared on its own, apart from its
	// folder, so that one shared with the user is found too.
	shared access.Kind
	// everyone is set for a kind that isn't in folders, and that everyone who
	// signs in can see. Its access_in is null.
	everyone bool
	// owned is set for a kind of which some are one person's own, which only they
	// find. Its query has one more column, owner_id, which is null for the rest.
	owned bool
}

// sources has everything people can make and open. Something new goes here, and
// gets a SearchKind.
var sources = []source{
	{
		kind:   glintv1.SearchKind_SEARCH_KIND_CHART,
		tables: []string{"charts"},
		query: `SELECT id, name, description, folder_id AS access_in, folder_id, created_by, updated_at,
			coalesce(config->>'type', '') AS chart_type, '{}'::text[] AS contents,
			-- The labels and notes of its highlights, in order.
			ARRAY(SELECT t FROM jsonb_array_elements(CASE jsonb_typeof(config->'highlights') WHEN 'array' THEN config->'highlights' ELSE '[]'::jsonb END)
				WITH ORDINALITY h(item, n), LATERAL (VALUES (1, item->>'label'), (2, item->>'note')) v(k, t)
				WHERE t <> '' ORDER BY n, k) AS texts, '{}'::text[] AS tags
			FROM charts`,
		recent: "chart_id",
		shared: access.Chart,
	},
	{
		kind:   glintv1.SearchKind_SEARCH_KIND_DASHBOARD,
		tables: []string{"dashboards", "dashboard_charts", "dashboard_texts"},
		query: `SELECT id, name, description, folder_id AS access_in, folder_id, created_by, updated_at, '' AS chart_type,
			ARRAY(SELECT c.title FROM dashboard_charts c WHERE c.dashboard_id = dashboards.id ORDER BY c.position) AS contents,
			ARRAY(SELECT t.markdown FROM dashboard_texts t WHERE t.dashboard_id = dashboards.id ORDER BY t.grid_row, t.grid_column) AS texts, '{}'::text[] AS tags
			FROM dashboards`,
		recent: "dashboard_id",
		shared: access.Dashboard,
	},
	{
		kind:   glintv1.SearchKind_SEARCH_KIND_DOCUMENT,
		tables: []string{"documents", "document_blocks", "document_charts", "document_images"},
		query: `SELECT id, name, description, folder_id AS access_in, folder_id, created_by, updated_at, '' AS chart_type,
			ARRAY(SELECT c.title FROM document_charts c JOIN document_blocks b ON b.id = c.block_id
				WHERE c.document_id = documents.id ORDER BY b.position, c.slot) AS contents,
			-- Its text, its tables' rows, its charts' and link cards' captions,
			-- and its images' descriptions and captions, from top to bottom.
			ARRAY(SELECT t FROM (
				SELECT b.position, 0 AS slot, b.markdown AS t FROM document_blocks b WHERE b.document_id = documents.id AND b.kind = 'text'
				UNION ALL
				SELECT b.position, r.n, (SELECT string_agg(c->>'markdown', ' · ' ORDER BY m)
					FROM jsonb_array_elements(r.tr->'cells') WITH ORDINALITY x(c, m) WHERE c->>'markdown' <> '')
				FROM document_blocks b, jsonb_array_elements(b.table_content->'rows') WITH ORDINALITY r(tr, n)
					WHERE b.document_id = documents.id AND b.kind = 'table'
				UNION ALL
				SELECT b.position, c.slot, c.caption FROM document_charts c JOIN document_blocks b ON b.id = c.block_id
					WHERE c.document_id = documents.id AND c.caption <> ''
				UNION ALL
				SELECT b.position, 0, b.link_caption FROM document_blocks b
					WHERE b.document_id = documents.id AND b.kind = 'link' AND b.link_caption <> ''
				UNION ALL
				SELECT b.position, i.slot, t FROM document_images i JOIN document_blocks b ON b.id = i.block_id,
					unnest(ARRAY[i.description, i.caption]) t
					WHERE i.document_id = documents.id AND t <> ''
			) parts WHERE t IS NOT NULL ORDER BY position, slot) AS texts, tags
			FROM documents`,
		recent: "document_id",
		shared: access.Document,
	},
	{
		kind:   glintv1.SearchKind_SEARCH_KIND_FOLDER,
		tables: []string{"folders"},
		query: `SELECT id, name, '' AS description, id AS access_in, parent_id AS folder_id, created_by, updated_at,
			'' AS chart_type, '{}'::text[] AS contents, '{}'::text[] AS texts, '{}'::text[] AS tags FROM folders`,
	},
	{
		// Only its words. Its SQL and tables are for whoever can query them.
		kind:   glintv1.SearchKind_SEARCH_KIND_CONTEXT,
		tables: []string{"context_entries"},
		query: `SELECT id, name, meaning AS description, NULL::uuid AS access_in, NULL::uuid AS folder_id, created_by, updated_at,
			'' AS chart_type, other_names AS contents, '{}'::text[] AS texts, '{}'::text[] AS tags, owner_id FROM context_entries
			WHERE archived_at IS NULL`,
		everyone: true,
		owned:    true,
	},
}

// notSearched has every other table, and why search leaves it out. A test fails
// for a table that is neither here nor in sources.
var notSearched = map[string]string{
	"audit_events":           "the audit log, read in Settings by admins only",
	"audit_queries":          "the audit log, read in Settings by admins only",
	"audit_sql":              "the audit log, read in Settings by admins only",
	"bookmarks":              "each user's own list of things search already finds",
	"chart_grants":           "who may see what, which is managed by sharing",
	"context_attachments":    "examples kept with an entry, which search finds",
	"context_images":         "which images an entry's documents have",
	"context_charts":         "how a metric is worked out, for whoever can query its connection",
	"context_connections":    "where context applies",
	"context_lookups":        "words nobody has defined, which the Context page lists for admins",
	"context_segments":       "SQL, for whoever can query its connection",
	"context_suggestions":    "for admins to decide on, which the Context page lists",
	"context_tables":         "tables, for whoever can query their connection",
	"context_unneeded_words": "words that need no definition, not something people open",
	"context_versions":       "each entry's history, which its page lists",
	"dashboard_grants":       "who may see what, which is managed by sharing",
	"document_grants":        "who may see what, which is managed by sharing",
	"connection_grants":      "who may query what, which is managed in Settings",
	"connections":            "set up in Settings, by admins only",
	"folder_grants":          "who may see what, which is managed by sharing",
	"group_members":          "managed in Settings",
	"groups":                 "managed in Settings",
	"invitation_groups":      "managed in Settings",
	"invitations":            "managed in Settings",
	"notifications":          "each user's own, which the header's bell lists",
	"recently_opened":        "each user's own list of things search already finds",
	"shown_charts":           "how to draw charts an AI app showed one person, kept for 30 days",
	"sessions":               "not something people open",
	"identities":             "ways to sign in, not something people open",
	"passkeys":               "ways to sign in, not something people open",
	"passkey_challenges":     "kept for minutes while signing in",
	"sign_in_attempts":       "kept for minutes while signing in",
	"sign_in_links":          "managed in Settings, and by the glint command",
	"app_clients":            "what AI apps say about themselves, not something people open",
	"app_grants":             "managed on the Account page, not something people open",
	"app_tokens":             "not something people open",
	"email_settings":         "managed in Settings › Email, not something people open",
	"identity_providers":     "managed in Settings › Sign-in, not something people open",
	"scim_links":             "who an identity provider manages, not something people open",
	"settings":               "not something people open",
	"source_columns":         "a customer's database, not something made in Glint",
	"source_foreign_keys":    "a customer's database, not something made in Glint",
	"source_tables":          "a customer's database, not something made in Glint",
	"users":                  "managed in Settings",
}
