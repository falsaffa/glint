// Package clickhouse reads customers' ClickHouse databases for package source.
// It uses ClickHouse's HTTP interface, which every server and ClickHouse Cloud
// have, and which sends values as text with all their digits.
package clickhouse

import (
	"context"
	"fmt"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/falsaffa/glint/backend/internal/source"
)

// testTimeout leaves time for a ClickHouse Cloud service to wake up, and is
// within the minute after which many proxies give up.
const testTimeout = 50 * time.Second

// The oldest version whose engine reads SQL as Glint expects.
const minimumYear, minimumMonth = 24, 8

// withoutSSL is the one SSL mode that isn't verify-full.
const withoutSSL = "disable"

// Config says how to reach a ClickHouse server. It is a source.Database.
type Config struct {
	Host string
	// Port is for HTTP, not for ClickHouse's own protocol.
	Port uint16
	// Database is the one whose tables SQL can name on their own.
	Database string
	Username string
	Password string
	// SSLMode is disable or verify-full, as in libpq. Nothing in between, since
	// ClickHouse gets the password itself: without knowing who the server is,
	// it would go to whoever answers.
	SSLMode string
	// MaxQueries is how many queries Glint runs at once. Whoever calls Query
	// sees to it.
	MaxQueries int
}

// Test connects and checks that Glint supports the server, and looks for tables
// the user can read and rights to change data.
func (cfg Config) Test(ctx context.Context) (source.Report, error) {
	within, cancel := context.WithTimeout(ctx, testTimeout)
	defer cancel()
	rows, err := cfg.ask(within, "SELECT version(), getSetting('readonly')")
	if err != nil {
		return source.Report{}, cfg.explain(ctx, err)
	}
	if len(rows) != 1 || len(rows[0]) != 2 {
		return source.Report{}, cfg.explain(ctx, errNotClickHouse)
	}
	version, readonly := rows[0][0], rows[0][1]
	if !supported(version) {
		return source.Report{}, source.NewConnectError(fmt.Sprintf("This server runs ClickHouse %s. Glint needs version %d.%d or newer.", version, minimumYear, minimumMonth), nil)
	}
	var (
		wg        sync.WaitGroup
		report    source.Report
		tables    [][]string
		tablesErr error
	)
	wg.Go(func() { tables, tablesErr = cfg.ask(within, "SELECT 1 FROM system.tables WHERE "+visible+" LIMIT 1") })
	// The user's own profile is read-only if Glint couldn't choose the setting.
	if readonly == "1" {
		wg.Go(func() { report.CanWrite = cfg.canWrite(within) })
	}
	wg.Wait()
	if tablesErr != nil {
		return source.Report{}, cfg.explain(ctx, tablesErr)
	}
	report.SeesNothing = len(tables) == 0
	return report, nil
}

// supported says whether a version such as 24.8.14.39 is new enough.
func supported(version string) bool {
	year, rest, _ := strings.Cut(version, ".")
	month, _, _ := strings.Cut(rest, ".")
	y, yearErr := strconv.Atoi(year)
	m, monthErr := strconv.Atoi(month)
	return yearErr == nil && monthErr == nil && (y > minimumYear || y == minimumYear && m >= minimumMonth)
}

// canWrite reads what the user and its roles are granted. A failure to ask is
// no reason to warn.
func (cfg Config) canWrite(ctx context.Context) bool {
	grants, err := cfg.ask(ctx, "SHOW GRANTS")
	if err != nil {
		return false
	}
	roles, err := cfg.ask(ctx, "SHOW ENABLED ROLES")
	if err != nil {
		return writes(grants)
	}
	for _, role := range roles {
		if len(role) == 0 {
			continue
		}
		// A role is only named among the user's own grants.
		more, err := cfg.ask(ctx, "SHOW GRANTS FOR "+quote(role[0]))
		if err == nil {
			grants = append(grants, more...)
		}
	}
	return writes(grants)
}

// changing are the rights that change data or tables, by their first word.
var changing = map[string]bool{
	"ALL": true, "INSERT": true, "ALTER": true, "CREATE": true, "DROP": true, "TRUNCATE": true, "DELETE": true, "UPDATE": true, "OPTIMIZE": true,
}

// writes looks for such rights in lines such as "GRANT SELECT, INSERT ON shop.*
// TO glint". A line without ON gives a role.
func writes(grants [][]string) bool {
	for _, row := range grants {
		if len(row) == 0 {
			continue
		}
		rights, isGrant := strings.CutPrefix(row[0], "GRANT ")
		rights, _, hasTarget := strings.Cut(rights, " ON ")
		if !isGrant || !hasTarget {
			continue
		}
		for right := range strings.SplitSeq(rights, ", ") {
			name, _, _ := strings.Cut(right, "(")
			// Temporary tables hold only what the user puts there.
			first, _, _ := strings.Cut(name, " ")
			if changing[first] && !strings.Contains(name, "TEMPORARY TABLE") {
				return true
			}
		}
	}
	return false
}

// quote writes a name for SQL.
func quote(name string) string {
	return "`" + strings.NewReplacer(`\`, `\\`, "`", "\\`").Replace(name) + "`"
}

// Query says that this isn't built yet: see the build order in
// docs/specs/20261227091926-clickhouse-connections.md.
func (cfg Config) Query(context.Context, string, []source.Param, source.Limits) (*source.Result, error) {
	return nil, &source.QueryError{Message: "Glint can't run SQL on ClickHouse yet."}
}
