package connections

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strconv"

	"connectrpc.com/connect"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/access"
	"github.com/falsaffa/glint/backend/internal/audit"
	"github.com/falsaffa/glint/backend/internal/source"
)

func target(id, name string) audit.Target {
	return audit.Target{Kind: audit.Connection, ID: id, Name: name}
}

// settingsOf lists a connection's settings for the audit log, always in the
// same order for a kind. It never has the password or key.
func settingsOf(d Details, r row) []audit.Change {
	text := func(s *string) string {
		if s == nil {
			return ""
		}
		return *s
	}
	out := []audit.Change{{What: "Name", After: d.Name}}
	switch r.kind {
	case KindPostgres:
		port := ""
		if r.port != nil {
			port = strconv.Itoa(int(*r.port))
		}
		out = append(out, []audit.Change{
			{What: "Host", After: text(r.host)}, {What: "Port", After: port},
			{What: "Database", After: text(r.database)}, {What: "Username", After: text(r.username)},
			{What: "SSL mode", After: text(r.sslMode)},
		}...)
	case KindBigQuery:
		most := "No limit"
		if r.maxBytes != nil {
			most = fmt.Sprintf("%.4g GB", float64(*r.maxBytes)/(1<<30))
		}
		out = append(out, []audit.Change{
			{What: "Project", After: text(r.project)}, {What: "Service account", After: text(r.serviceAccount)},
			{What: "Most a query can read", After: most},
		}...)
	}
	return append(out, audit.Change{What: "Time zone", After: d.TimeZone})
}

// changed compares two lists from settingsOf for the same kind.
func changed(before, after []audit.Change) []audit.Change {
	out := make([]audit.Change, len(after))
	for i, c := range after {
		out[i] = audit.Change{What: c.What, Before: before[i].After, After: c.After}
	}
	return audit.Changed(out...)
}

// canQuery writes who can query a connection as grants, which have only one level.
func canQuery(list []access.Principal) []access.Grant {
	out := make([]access.Grant, len(list))
	for i, p := range list {
		out[i] = access.Grant{Principal: p, Level: access.Viewer}
	}
	return out
}

// startQuery records a query that's about to run on conn, if an admin turned
// that on. If it can't, the query mustn't run, and the error says so.
func (s *Service) startQuery(ctx context.Context, conn Connection, q audit.Query) (*audit.Running, error) {
	q.Connection = target(conn.ID, conn.Name)
	running, err := audit.StartQuery(ctx, s.Store.pool, q)
	if err != nil && ctx.Err() == nil {
		slog.Error("couldn't record a query, so it didn't run", "connection", conn.ID, "error", err)
		return nil, tell(connect.CodeUnavailable, "Glint couldn't record this query in the audit log, so it didn't run. Try again.")
	}
	return running, err
}

// endQuery records how a query ended.
func endQuery(ctx context.Context, running *audit.Running, result *source.Result, err error) {
	var queryErr *source.QueryError
	switch {
	case err == nil:
		running.End(ctx, audit.Worked, "", len(result.Rows))
	case ctx.Err() != nil || errors.Is(err, context.Canceled):
		running.End(ctx, audit.Cancelled, "", 0)
	case errors.As(err, &queryErr):
		running.End(ctx, audit.Failed, queryErr.Code, 0)
	default:
		running.End(ctx, audit.Failed, "", 0)
	}
}

// refused records a query that someone isn't allowed to run, when err is that
// they aren't. It returns the error to answer with.
func (s *Service) refused(ctx context.Context, err error, action audit.Action, connectionID, sql string, values []*glintv1.FilterValue) error {
	if connect.CodeOf(err) != connect.CodePermissionDenied {
		return err
	}
	conn, notFound := s.get(ctx, connectionID)
	if notFound != nil {
		return err
	}
	if failed := audit.RefuseQuery(ctx, s.Store.pool, audit.Query{
		Action: action, Connection: target(conn.ID, conn.Name), SQL: sql, Filters: values,
	}); failed != nil {
		return failed
	}
	return err
}
