package scim

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/audit"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/notify"
	"github.com/falsaffa/glint/backend/internal/settings"
)

// member is a Glint account as its provider sees it.
type member struct {
	ID          string
	Name        string
	Email       string
	Deactivated bool
	ExternalID  string
	Created     time.Time
	Updated     time.Time
	// deactivatedBySCIM means SCIM may reactivate them.
	deactivatedBySCIM bool
}

const memberColumns = `u.id, u.name, u.email, u.deactivated_at IS NOT NULL, l.external_id, l.created_at, l.updated_at, l.deactivated_by_scim`

func scanMember(row pgx.Row) (member, error) {
	var m member
	err := row.Scan(&m.ID, &m.Name, &m.Email, &m.Deactivated, &m.ExternalID, &m.Created, &m.Updated, &m.deactivatedBySCIM)
	if errors.Is(err, pgx.ErrNoRows) {
		return member{}, errNotFound
	}
	return m, err
}

// splitName gives SCIM's given and family names from Glint's one name.
func splitName(name string) (given, family string) {
	given, family, _ = strings.Cut(strings.TrimSpace(name), " ")
	return given, strings.TrimSpace(family)
}

func (s *Server) resource(m member) map[string]any {
	given, family := splitName(m.Name)
	out := map[string]any{
		"schemas":     []string{userSchema},
		"id":          m.ID,
		"userName":    m.Email,
		"displayName": m.Name,
		"name":        map[string]any{"formatted": m.Name, "givenName": given, "familyName": family},
		"emails":      []map[string]any{{"value": m.Email, "type": "work", "primary": true}},
		"active":      !m.Deactivated,
		"meta": map[string]any{
			"resourceType": "User", "created": m.Created.UTC().Format(time.RFC3339),
			"lastModified": m.Updated.UTC().Format(time.RFC3339), "location": s.base.JoinPath("Users", m.ID).String(),
		},
	}
	if m.ExternalID != "" {
		out["externalId"] = m.ExternalID
	}
	return out
}

// member returns someone the provider manages.
func (s *Server) member(ctx context.Context, provider, id string) (member, error) {
	if uuid.Validate(id) != nil {
		return member{}, errNotFound
	}
	return scanMember(s.pool.QueryRow(ctx, `
		SELECT `+memberColumns+` FROM scim_links l JOIN users u ON u.id = l.user_id
		WHERE l.provider_id = $1 AND l.user_id = $2 AND NOT l.removed`, provider, id))
}

// filterPattern is the filters providers send, such as userName eq "ada@example.com".
var filterPattern = regexp.MustCompile(`(?i)^\s*(userName|externalId|id|emails\.value|emails)\s+eq\s+"((?:[^"\\]|\\.)*)"\s*$`)

func (s *Server) listUsers(w http.ResponseWriter, r *http.Request) {
	ctx, q := r.Context(), r.URL.Query()
	where, args := "", []any{providerOf(ctx)}
	if filter := q.Get("filter"); filter != "" {
		match := filterPattern.FindStringSubmatch(filter)
		if match == nil {
			writeError(w, http.StatusBadRequest, "invalidFilter", `Glint understands only filters such as userName eq "ada@example.com", on userName, externalId, id, or emails.`)
			return
		}
		value, err := strconv.Unquote(`"` + match[2] + `"`)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalidFilter", "The filter's value isn't a valid string.")
			return
		}
		args = append(args, value)
		switch strings.ToLower(match[1]) {
		case "username", "emails.value", "emails":
			where = ` AND lower(u.email) = lower($2)`
		case "externalid":
			where = ` AND l.external_id = $2`
		case "id":
			where = ` AND u.id::text = $2`
		}
	}
	start, _ := strconv.Atoi(q.Get("startIndex"))
	start = max(start, 1)
	count, err := strconv.Atoi(q.Get("count"))
	if err != nil || count > maxResults || count < 0 {
		count = maxResults
	}
	from := ` FROM scim_links l JOIN users u ON u.id = l.user_id WHERE l.provider_id = $1 AND NOT l.removed` + where
	var total int
	if err := s.pool.QueryRow(ctx, `SELECT count(*)`+from, args...).Scan(&total); err != nil {
		s.fail(w, r, fmt.Errorf("count SCIM users: %w", err))
		return
	}
	rows, err := s.pool.Query(ctx, `SELECT `+memberColumns+from+fmt.Sprintf(` ORDER BY l.created_at, u.id OFFSET %d LIMIT %d`, start-1, count), args...)
	if err != nil {
		s.fail(w, r, fmt.Errorf("list SCIM users: %w", err))
		return
	}
	defer rows.Close()
	var resources []any
	for rows.Next() {
		m, err := scanMember(rows)
		if err != nil {
			s.fail(w, r, fmt.Errorf("read SCIM user: %w", err))
			return
		}
		resources = append(resources, s.resource(m))
	}
	if err := rows.Err(); err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, list(resources, total, start))
}

func (s *Server) getUser(w http.ResponseWriter, r *http.Request) {
	m, err := s.member(r.Context(), providerOf(r.Context()), r.PathValue("id"))
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, s.resource(m))
}

// flexBool reads true, false, "True", or "false": Microsoft Entra sends strings.
type flexBool bool

func (b *flexBool) UnmarshalJSON(data []byte) error {
	var v any
	if err := json.Unmarshal(data, &v); err != nil {
		return err
	}
	switch v := v.(type) {
	case bool:
		*b = flexBool(v)
	case string:
		parsed, err := strconv.ParseBool(strings.ToLower(v))
		if err != nil {
			return fmt.Errorf("active must be true or false, not %q", v)
		}
		*b = flexBool(parsed)
	default:
		return errors.New("active must be true or false")
	}
	return nil
}

type nameIn struct {
	Formatted  string `json:"formatted"`
	GivenName  string `json:"givenName"`
	FamilyName string `json:"familyName"`
}

type emailIn struct {
	Value   string `json:"value"`
	Primary bool   `json:"primary"`
}

// userIn is a user as a provider sends it.
type userIn struct {
	UserName    string    `json:"userName"`
	ExternalID  *string   `json:"externalId"`
	DisplayName string    `json:"displayName"`
	Name        nameIn    `json:"name"`
	Emails      []emailIn `json:"emails"`
	Active      *flexBool `json:"active"`
}

// change is what a request changes about someone. Nil is no change.
type change struct {
	name, given, family *string
	email               *string
	externalID          *string
	active              *bool
}

func ptr[T any](v T) *T { return &v }

func firstEmail(emails []emailIn) string {
	for _, e := range emails {
		if e.Primary && e.Value != "" {
			return e.Value
		}
	}
	for _, e := range emails {
		if e.Value != "" {
			return e.Value
		}
	}
	return ""
}

func (in userIn) change() change {
	var c change
	switch {
	case strings.TrimSpace(in.DisplayName) != "":
		c.name = ptr(in.DisplayName)
	case strings.TrimSpace(in.Name.Formatted) != "":
		c.name = ptr(in.Name.Formatted)
	case in.Name.GivenName != "" || in.Name.FamilyName != "":
		c.given, c.family = ptr(in.Name.GivenName), ptr(in.Name.FamilyName)
	}
	if email := firstEmail(in.Emails); email != "" {
		c.email = ptr(email)
	} else if strings.Contains(in.UserName, "@") {
		c.email = ptr(in.UserName)
	}
	c.externalID = in.ExternalID
	if in.Active != nil {
		c.active = ptr(bool(*in.Active))
	}
	return c
}

func readUser(r *http.Request) (userIn, error) {
	var in userIn
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		return userIn{}, invalid("Glint couldn't read this user: " + err.Error())
	}
	return in, nil
}

func checkEmail(email string) error {
	email = strings.TrimSpace(email)
	if !strings.Contains(email, "@") || len(email) > 320 || strings.ContainsAny(email, " \t\r\n") {
		return invalid("Glint needs each person's email, as their userName or primary email.")
	}
	return nil
}

func (s *Server) createUser(w http.ResponseWriter, r *http.Request) {
	ctx, provider := r.Context(), providerOf(r.Context())
	in, err := readUser(r)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	c := in.change()
	if c.email == nil {
		s.fail(w, r, invalid("Glint needs each person's email, as their userName or primary email."))
		return
	}
	if err := checkEmail(*c.email); err != nil {
		s.fail(w, r, err)
		return
	}
	id, made, err := s.link(ctx, provider, c)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	// Linking someone who already uses Glint changes nothing else about them,
	// but the provider may be adding them as deactivated, or adding them back.
	m, err := s.apply(ctx, provider, id, change{active: c.active})
	if err != nil {
		s.fail(w, r, err)
		return
	}
	s.done(ctx, provider)
	if made {
		slog.Info("SCIM added someone", "provider", provider, "user", m.ID)
	} else {
		slog.Info("SCIM linked someone", "provider", provider, "user", m.ID)
	}
	w.Header().Set("Location", s.base.JoinPath("Users", m.ID).String())
	writeJSON(w, http.StatusCreated, s.resource(m))
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

// newName is the name of someone SCIM adds: the provider's, or else their
// email's first part.
func (c change) newName() string {
	name := strings.TrimSpace(deref(c.name))
	if name == "" {
		name = strings.TrimSpace(deref(c.given) + " " + deref(c.family))
	}
	if name == "" {
		name, _, _ = strings.Cut(strings.TrimSpace(*c.email), "@")
	}
	return name
}

// link starts managing the account with the change's email, and returns its
// ID. With no such account, it makes one if the provider may add people, and
// says so with made.
func (s *Server) link(ctx context.Context, provider string, c change) (id string, made bool, err error) {
	options, err := s.providers.SCIMOptionsOf(ctx, provider)
	if err != nil {
		return "", false, err
	}
	by, err := s.actor(ctx, provider)
	if err != nil {
		return "", false, err
	}
	email, externalID := strings.TrimSpace(*c.email), deref(c.externalID)
	err = pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		// Two providers adding the same person at once make only one account.
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('glint.scim_add'))`); err != nil {
			return fmt.Errorf("wait for other SCIM requests: %w", err)
		}
		rows, err := tx.Query(ctx, `SELECT id::text FROM users WHERE lower(email) = lower($1) ORDER BY created_at LIMIT 2`, email)
		if err != nil {
			return fmt.Errorf("find account: %w", err)
		}
		ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			return fmt.Errorf("find account: %w", err)
		}
		switch {
		case len(ids) == 0 && options.AddsPeople:
			if id, err = auth.AddAccount(ctx, tx, email, c.newName(), options.Role); err != nil {
				return err
			}
			made = true
		case len(ids) == 0:
			return &scimError{
				status: http.StatusForbidden,
				detail: "Glint adds only invited people from this provider. Invite them in Glint, or let this provider add people in Glint's Settings › Sign-in.",
			}
		case len(ids) == 2:
			return &scimError{status: http.StatusConflict, scimType: "uniqueness", detail: "Several Glint accounts have this email, so Glint can't tell which this is. Ask a Glint Admin."}
		default:
			id = ids[0]
		}
		tag, err := tx.Exec(ctx, `
			INSERT INTO scim_links (provider_id, user_id, external_id, made_by_scim) VALUES ($1, $2, $3, $4)
			ON CONFLICT (provider_id, user_id) DO UPDATE SET removed = false, external_id = excluded.external_id, updated_at = now()
			WHERE scim_links.removed`, provider, id, externalID, made)
		if err != nil {
			return fmt.Errorf("link account: %w", err)
		}
		if tag.RowsAffected() == 0 {
			return &scimError{status: http.StatusConflict, scimType: "uniqueness", detail: "This provider already manages the Glint account with this email."}
		}
		action, detail := glintv1.AuditAction_AUDIT_ACTION_USER_MANAGED, ""
		if made {
			action, detail = glintv1.AuditAction_AUDIT_ACTION_USER_ADDED, "As "+options.Role.WithArticle()
		}
		if err := record(ctx, tx, action, id, detail); err != nil {
			return err
		}
		if made {
			return notify.Admins(ctx, tx, by, notify.Event{
				Title:  by.Name + " added " + c.newName() + " to Glint",
				Detail: "As " + options.Role.WithArticle(),
				Target: notify.Target{Kind: notify.User, ID: id},
			})
		}
		return nil
	})
	return id, made, err
}

func (s *Server) replaceUser(w http.ResponseWriter, r *http.Request) {
	ctx, provider := r.Context(), providerOf(r.Context())
	if _, err := s.member(ctx, provider, r.PathValue("id")); err != nil {
		s.fail(w, r, err)
		return
	}
	in, err := readUser(r)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	s.change(w, r, in.change())
}

// patchIn is a PATCH request's body.
type patchIn struct {
	Schemas    []string `json:"schemas"`
	Operations []struct {
		Op    string          `json:"op"`
		Path  string          `json:"path"`
		Value json.RawMessage `json:"value"`
	} `json:"Operations"`
}

// emailPath is an email's value, as in emails[type eq "work"].value.
var emailPath = regexp.MustCompile(`(?i)^emails(\[[^\]]*\])?(\.value)?$`)

// set applies one attribute of a PATCH to c. It ignores attributes Glint
// doesn't keep, such as a title, as providers send many.
func (c *change) set(path string, value json.RawMessage) error {
	path = strings.TrimPrefix(strings.ToLower(path), strings.ToLower(userSchema)+":")
	text := func() (*string, error) {
		var v string
		if err := json.Unmarshal(value, &v); err != nil {
			return nil, invalid(path + " must be a string")
		}
		return &v, nil
	}
	var err error
	switch {
	case path == "active":
		var b flexBool
		if err := json.Unmarshal(value, &b); err != nil {
			return invalid(err.Error())
		}
		c.active = ptr(bool(b))
	case path == "username":
		var v *string
		if v, err = text(); err == nil && strings.Contains(*v, "@") {
			c.email = v
		}
	case path == "displayname", path == "name.formatted":
		c.name, err = text()
	case path == "name.givenname":
		c.given, err = text()
	case path == "name.familyname":
		c.family, err = text()
	case path == "name":
		var n nameIn
		if err := json.Unmarshal(value, &n); err != nil {
			return invalid("name must be an object")
		}
		if n.Formatted != "" {
			c.name = ptr(n.Formatted)
		} else {
			c.given, c.family = ptr(n.GivenName), ptr(n.FamilyName)
		}
	case path == "externalid":
		c.externalID, err = text()
	case path == "emails":
		var emails []emailIn
		if err := json.Unmarshal(value, &emails); err != nil {
			return invalid("emails must be a list")
		}
		if email := firstEmail(emails); email != "" {
			c.email = ptr(email)
		}
	case emailPath.MatchString(path):
		c.email, err = text()
	}
	return err
}

func (s *Server) patchUser(w http.ResponseWriter, r *http.Request) {
	ctx, provider := r.Context(), providerOf(r.Context())
	if _, err := s.member(ctx, provider, r.PathValue("id")); err != nil {
		s.fail(w, r, err)
		return
	}
	var in patchIn
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		s.fail(w, r, invalid("Glint couldn't read this change: "+err.Error()))
		return
	}
	var c change
	for _, op := range in.Operations {
		switch strings.ToLower(op.Op) {
		case "add", "replace":
			if op.Path != "" {
				if err := c.set(op.Path, op.Value); err != nil {
					s.fail(w, r, err)
					return
				}
				continue
			}
			// Without a path, the value has the attributes, as Okta sends them.
			var attributes map[string]json.RawMessage
			if err := json.Unmarshal(op.Value, &attributes); err != nil {
				s.fail(w, r, &scimError{status: http.StatusBadRequest, scimType: "invalidSyntax", detail: "Without a path, the value must be an object of attributes."})
				return
			}
			for path, value := range attributes {
				if err := c.set(path, value); err != nil {
					s.fail(w, r, err)
					return
				}
			}
		case "remove":
			if strings.EqualFold(op.Path, "externalId") {
				c.externalID = ptr("")
			}
		default:
			s.fail(w, r, &scimError{status: http.StatusBadRequest, scimType: "invalidSyntax", detail: fmt.Sprintf("Glint doesn't know the operation %q.", op.Op)})
			return
		}
	}
	s.change(w, r, c)
}

// change applies c to the person in the request, and answers with them.
func (s *Server) change(w http.ResponseWriter, r *http.Request, c change) {
	ctx, provider := r.Context(), providerOf(r.Context())
	if c.email != nil {
		if err := checkEmail(*c.email); err != nil {
			s.fail(w, r, err)
			return
		}
	}
	m, err := s.apply(ctx, provider, r.PathValue("id"), c)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	s.done(ctx, provider)
	writeJSON(w, http.StatusOK, s.resource(m))
}

// apply makes the change to someone the provider manages.
func (s *Server) apply(ctx context.Context, provider, id string, c change) (member, error) {
	m, err := s.member(ctx, provider, id)
	if err != nil {
		return member{}, err
	}
	name := c.name
	if name == nil && (c.given != nil || c.family != nil) {
		given, family := splitName(m.Name)
		if c.given != nil {
			given = *c.given
		}
		if c.family != nil {
			family = *c.family
		}
		name = ptr(strings.TrimSpace(given + " " + family))
	}
	if name != nil {
		trimmed := strings.TrimSpace(*name)
		if trimmed == "" || len([]rune(trimmed)) > 100 {
			name = nil
		} else {
			name = &trimmed
		}
	}
	if name != nil || c.email != nil {
		var email *string
		if c.email != nil {
			email = ptr(strings.TrimSpace(*c.email))
		}
		if err := setDetails(ctx, s.pool, id, name, email); err != nil {
			return member{}, fmt.Errorf("change account: %w", err)
		}
	}
	if _, err := s.pool.Exec(ctx, `
		UPDATE scim_links SET external_id = coalesce($3, external_id), updated_at = now()
		WHERE provider_id = $1 AND user_id = $2`, provider, id, c.externalID); err != nil {
		return member{}, fmt.Errorf("change link: %w", err)
	}
	if c.active != nil {
		if err := s.setActive(ctx, provider, m, *c.active); err != nil {
			return member{}, err
		}
	}
	return s.member(ctx, provider, id)
}

// setDetails changes someone's name or email, where they're given.
func setDetails(ctx context.Context, pool *pgxpool.Pool, id string, name, email *string) error {
	return pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		var before, after struct{ name, email string }
		if err := tx.QueryRow(ctx, `SELECT name, email FROM users WHERE id = $1 FOR NO KEY UPDATE`, id).Scan(&before.name, &before.email); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, `UPDATE users SET name = coalesce($2, name), email = coalesce($3, email) WHERE id = $1 RETURNING name, email`,
			id, name, email).Scan(&after.name, &after.email); err != nil {
			return err
		}
		changes := auth.DetailsChanged(before.name, before.email, after.name, after.email)
		if len(changes) == 0 {
			return nil
		}
		return record(ctx, tx, glintv1.AuditAction_AUDIT_ACTION_USER_DETAILS_CHANGED, id, "", changes...)
	})
}

// record adds an entry about a user to the audit log.
func record(ctx context.Context, tx pgx.Tx, action audit.Action, id, detail string, changes ...audit.Change) error {
	who := audit.Target{Kind: audit.User, ID: id}
	if err := tx.QueryRow(ctx, `SELECT coalesce(nullif(name, ''), email) FROM users WHERE id = $1`, id).Scan(&who.Name); err != nil {
		return err
	}
	return audit.Record(ctx, tx, audit.Event{Action: action, Target: who, Detail: detail, Changes: changes})
}

// actor is the provider, as notifications name it.
func (s *Server) actor(ctx context.Context, provider string) (notify.Actor, error) {
	var name string
	if err := s.pool.QueryRow(ctx, `SELECT name FROM identity_providers WHERE id = $1`, provider).Scan(&name); err != nil {
		return notify.Actor{}, fmt.Errorf("name provider: %w", err)
	}
	return notify.Actor{Name: name}, nil
}

// setActive deactivates someone, as an Admin would, or reactivates them if
// SCIM deactivated them. Someone an Admin deactivated stays deactivated.
func (s *Server) setActive(ctx context.Context, provider string, m member, active bool) error {
	by, err := s.actor(ctx, provider)
	if err != nil {
		return err
	}
	switch {
	case !active && !m.Deactivated:
		if _, err := s.accounts.Deactivate(ctx, by, m.ID); errors.Is(err, settings.ErrLastAdmin) {
			return &scimError{
				status: http.StatusBadRequest, scimType: "mutability",
				detail: "Glint needs at least one active Admin, and this is the last. Make someone else an Admin in Glint first.",
				record: fmt.Sprintf("SCIM couldn't deactivate %s (%s), since they're Glint's last active Admin. Make someone else an Admin.", m.Name, m.Email),
			}
		} else if err != nil {
			return fmt.Errorf("deactivate: %w", err)
		}
		if _, err := s.pool.Exec(ctx, `UPDATE scim_links SET deactivated_by_scim = true WHERE provider_id = $1 AND user_id = $2`, provider, m.ID); err != nil {
			return fmt.Errorf("remember SCIM deactivated them: %w", err)
		}
		slog.Info("deactivated through SCIM", "provider", provider, "user", m.ID)
	case active && m.Deactivated && m.deactivatedBySCIM:
		if _, err := s.accounts.Reactivate(ctx, by, m.ID); err != nil {
			return fmt.Errorf("reactivate: %w", err)
		}
		slog.Info("reactivated through SCIM", "provider", provider, "user", m.ID)
	case active && m.Deactivated:
		slog.Info("SCIM left someone deactivated, since an Admin deactivated them", "provider", provider, "user", m.ID)
	}
	return nil
}

func (s *Server) deleteUser(w http.ResponseWriter, r *http.Request) {
	ctx, provider := r.Context(), providerOf(r.Context())
	m, err := s.member(ctx, provider, r.PathValue("id"))
	if err != nil {
		s.fail(w, r, err)
		return
	}
	// Glint never deletes an account, so what they made stays where it is.
	if err := s.setActive(ctx, provider, m, false); err != nil {
		s.fail(w, r, err)
		return
	}
	err = pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE scim_links SET removed = true, updated_at = now() WHERE provider_id = $1 AND user_id = $2`, provider, m.ID); err != nil {
			return err
		}
		return record(ctx, tx, glintv1.AuditAction_AUDIT_ACTION_USER_UNMANAGED, m.ID, "")
	})
	if err != nil {
		s.fail(w, r, fmt.Errorf("remove link: %w", err))
		return
	}
	s.done(ctx, provider)
	w.WriteHeader(http.StatusNoContent)
}

// done clears any problem the provider had, since SCIM changed someone.
func (s *Server) done(ctx context.Context, provider string) {
	if err := s.providers.SetSCIMProblem(ctx, provider, ""); err != nil {
		slog.Error("clear SCIM problem", "error", err)
	}
}
