package connections

import (
	"context"
	"errors"
	"fmt"
	"strconv"

	"connectrpc.com/connect"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/access"
	"github.com/falsaffa/glint/backend/internal/audit"
	"github.com/falsaffa/glint/backend/internal/source"
	"github.com/falsaffa/glint/backend/internal/source/mongodb"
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
	case KindPostgres, KindClickHouse:
		port := ""
		if r.port != nil {
			port = strconv.Itoa(int(*r.port))
		}
		out = append(out, []audit.Change{
			{What: "Host", After: text(r.host)}, {What: "Port", After: port},
			{What: "Database", After: text(r.database)}, {What: "Username", After: text(r.username)},
			{What: "SSL mode", After: text(r.sslMode)}, {What: "Queries at once", After: strconv.Itoa(*r.maxQueries)},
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
	case KindMongoDB:
		out = append(out, []audit.Change{
			{What: "Address", After: text(r.host)}, {What: "Username", After: text(r.username)},
			{What: "Database", After: text(r.database)}, {What: "Sign-in database", After: text(r.authDatabase)},
			{What: "Replica set", After: text(r.replicaSet)}, {What: "TLS", After: mongoWords[text(r.tlsMode)]},
			{What: "Read from", After: mongoWords[text(r.readFrom)]}, {What: "Queries at once", After: strconv.Itoa(*r.maxQueries)},
		}...)
	}
	return append(out, audit.Change{What: "Time zone", After: d.TimeZone})
}

// mongoWords are MongoDB's settings as the form names them.
var mongoWords = map[string]string{
	string(mongodb.TLSVerify): "Verify", string(mongodb.TLSRequire): "Require", string(mongodb.TLSOff): "Off",
	string(mongodb.ReadSecondary): "A secondary when there is one", string(mongodb.ReadPrimary): "The primary",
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

// startQuery notes a query that's about to run on conn, for the audit log. It
// doesn't wait for anything.
func (s *Service) startQuery(ctx context.Context, conn Connection, q audit.Query) *audit.Running {
	q.Connection = target(conn.ID, conn.Name)
	return s.Store.log.Start(ctx, q)
}

// endQuery notes how a query ended, and how many rows it returned if it worked.
func endQuery(ctx context.Context, running *audit.Running, rows int, err error) {
	var queryErr *source.QueryError
	switch {
	case err == nil:
		running.End(audit.Worked, "", rows)
	case ctx.Err() != nil || errors.Is(err, context.Canceled):
		running.End(audit.Cancelled, "", 0)
	case errors.As(err, &queryErr):
		running.End(audit.Failed, queryErr.Code, 0)
	default:
		running.End(audit.Failed, "", 0)
	}
}

// refused notes a query that someone isn't allowed to run, when err is that
// they aren't.
func (s *Service) refused(ctx context.Context, err error, action audit.Action, connectionID, sql string, values []*glintv1.FilterValue) {
	if connect.CodeOf(err) != connect.CodePermissionDenied {
		return
	}
	if conn, notFound := s.get(ctx, connectionID); notFound == nil {
		s.Store.log.Refuse(ctx, audit.Query{Action: action, Connection: target(conn.ID, conn.Name), SQL: sql, Filters: values})
	}
}

// RecordRefused notes SQL that someone may not run on a connection, for
// whoever checks that before calling this service.
func (s *Service) RecordRefused(ctx context.Context, connectionID, sql string) {
	s.refused(ctx, connect.NewError(connect.CodePermissionDenied, nil), glintv1.AuditAction_AUDIT_ACTION_QUERY_RUN, connectionID, sql, nil)
}
