package filters

import (
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/falsaffa/glint/backend/internal/source/clickhouse/clickhousetest"
)

// clickHouseGrainsFound are queries on clicks, and the grains in them.
var clickHouseGrainsFound = []struct {
	name, sql string
	want      []string
}{
	{"by name, grouped by the name SELECT gives it", "SELECT toStartOfMonth(at) AS month, count() FROM clicks GROUP BY month ORDER BY month",
		[]string{"main query | at | month | toStartOfMonth(at) | toStartOfMonth(at)"}},
	{"in the list, GROUP BY, and ORDER BY, as one", "SELECT toMonday(o.at), count() FROM clicks o GROUP BY toMonday( o.at ) ORDER BY toMonday(o.at) DESC",
		[]string{"main query | o.at | week | toMonday(o.at) | toMonday(o.at) toMonday( o.at ) toMonday(o.at)"}},
	{"date_trunc", "SELECT date_trunc('Month', at) AS m, count() FROM clicks GROUP BY m", []string{"main query | at | month | date_trunc('Month', at) | 'Month'"}},
	{"dateTrunc, in a time zone", "SELECT dateTrunc('hour', at, 'Asia/Kolkata') AS m, count() FROM clicks GROUP BY m",
		[]string{"main query | at | hour | dateTrunc('hour', at, 'Asia/Kolkata') | 'hour'"}},
	{"two ways of writing one unit", "SELECT date_trunc('month', at), count() FROM clicks GROUP BY 1, toStartOfMonth(at)",
		[]string{"main query | at | month | date_trunc('month', at) | 'month' toStartOfMonth(at)"}},
	{"a week from Monday", "SELECT toStartOfWeek(at, 1) AS w, count() FROM clicks GROUP BY w", []string{"main query | at | week | toStartOfWeek(at, 1) | toStartOfWeek(at, 1)"}},
	{"a week from Monday, in a time zone", "SELECT toStartOfWeek(at_ms, 1, 'Asia/Tokyo') AS w, count() FROM clicks GROUP BY w",
		[]string{"main query | at_ms | week | toStartOfWeek(at_ms, 1, 'Asia/Tokyo') | toStartOfWeek(at_ms, 1, 'Asia/Tokyo')"}},
	{"a week from Sunday isn't Glint's", "SELECT toStartOfWeek(at) AS w, count() FROM clicks GROUP BY w", []string{"main query | at | ? | toStartOfWeek(at) | toStartOfWeek(at)"}},
	{"an interval", "SELECT toStartOfInterval(at, INTERVAL 1 HOUR) AS h, count() FROM clicks GROUP BY h",
		[]string{"main query | at | hour | toStartOfInterval(at, INTERVAL 1 HOUR) | toStartOfInterval(at, INTERVAL 1 HOUR)"}},
	{"an interval as a function, in a time zone", "SELECT toStartOfInterval(at, toIntervalMonth(1), 'Asia/Tokyo') AS h, count() FROM clicks GROUP BY h",
		[]string{"main query | at | month | toStartOfInterval(at, toIntervalMonth(1), 'Asia/Tokyo') | toStartOfInterval(at, toIntervalMonth(1), 'Asia/Tokyo')"}},
	{"an interval Glint has no word for", "SELECT toStartOfInterval(at, INTERVAL 15 MINUTE) AS h, count() FROM clicks GROUP BY h",
		[]string{"main query | at | ? | toStartOfInterval(at, INTERVAL 15 MINUTE) | toStartOfInterval(at, INTERVAL 15 MINUTE)"}},
	{"nor one by name", "SELECT toStartOfFifteenMinutes(at) AS h, count() FROM clicks GROUP BY h", []string{"main query | at | ? | toStartOfFifteenMinutes(at) | toStartOfFifteenMinutes(at)"}},
	{"casts around it", "SELECT toDate(toStartOfMonth(at)) AS a, toStartOfDay(at_ms)::Date AS b, toString(toStartOfHour(far_at)) AS c, count() FROM (SELECT at, at_ms, at AS far_at FROM clicks) GROUP BY a, b, c",
		[]string{"main query | at | month | toStartOfMonth(at) | toStartOfMonth(at)", "main query | at_ms | day | toStartOfDay(at_ms) | toStartOfDay(at_ms)", "main query | far_at | hour | toStartOfHour(far_at) | toStartOfHour(far_at)"}},
	{"given its column's own name", "SELECT toStartOfMonth(at) AS at, count() FROM clicks GROUP BY at ORDER BY at", []string{"main query | at | month | toStartOfMonth(at) | toStartOfMonth(at)"}},
	{"of a cast, and of a date", "SELECT toStartOfYear(toDate(at)) AS a, toStartOfQuarter(day) AS b, toStartOfYear(far_day) AS c, count() FROM clicks GROUP BY a, b, c",
		[]string{"main query | toDate(at) | year | toStartOfYear(toDate(at)) | toStartOfYear(toDate(at))", "main query | day | quarter | toStartOfQuarter(day) | toStartOfQuarter(day)", "main query | far_day | year | toStartOfYear(far_day) | toStartOfYear(far_day)"}},
	{"of a name given to a cast", "SELECT toDateTime(day) AS d, toStartOfMonth(d) AS m, count() FROM clicks GROUP BY d, m", []string{"main query | d | month | toStartOfMonth(d) | toStartOfMonth(d)"}},
	{"with subtotals", "SELECT toStartOfMonth(at) AS m, status, count() FROM clicks GROUP BY ROLLUP(m, status)", []string{"main query | at | month | toStartOfMonth(at) | toStartOfMonth(at)"}},
	{"in grouping sets", "SELECT toStartOfMonth(at) AS m, status, count() FROM clicks GROUP BY GROUPING SETS ((m, status), (m), ())", []string{"main query | at | month | toStartOfMonth(at) | toStartOfMonth(at)"}},
	{"in windows", "SELECT toStartOfMonth(at) AS m, sum(count()) OVER (ORDER BY m), rank() OVER (PARTITION BY toStartOfMonth(at) ORDER BY m DESC) FROM clicks GROUP BY m, toStartOfMonth(at)",
		[]string{"main query | at | month | toStartOfMonth(at) | toStartOfMonth(at) toStartOfMonth(at) toStartOfMonth(at)"}},
	{"the most of each unit", "SELECT toStartOfMonth(at) AS m, status, count() AS n FROM clicks GROUP BY m, status ORDER BY n DESC LIMIT 1 BY m", []string{"main query | at | month | toStartOfMonth(at) | toStartOfMonth(at)"}},
	{"in a CTE, a subquery, and a UNION", "WITH a AS (SELECT toStartOfMonth(at) AS m FROM clicks GROUP BY m) SELECT m FROM a UNION ALL (SELECT x FROM (SELECT toStartOfYear(day) AS x FROM clicks GROUP BY x))",
		[]string{"CTE a | at | month | toStartOfMonth(at) | toStartOfMonth(at)", "part 2 of the UNION › subquery in FROM on line 1 | day | year | toStartOfYear(day) | toStartOfYear(day)"}},
	{"a condition on the column doesn't matter", "SELECT toStartOfMonth(at) AS m, count() FROM clicks WHERE at >= '2020-01-01' GROUP BY m HAVING count() > 0", []string{"main query | at | month | toStartOfMonth(at) | toStartOfMonth(at)"}},

	{"a condition on the grain's name", "SELECT toStartOfMonth(at) AS m, count() FROM clicks WHERE m >= '2020-01-01' GROUP BY m", nil},
	{"a condition on a name for its name", "SELECT toStartOfMonth(at) AS m, toDate(m) AS d, count() FROM clicks GROUP BY m HAVING d >= '2020-01-01'", nil},
	{"inside something else", "SELECT formatDateTime(toStartOfMonth(at), '%Y') AS m, count() FROM clicks GROUP BY m", nil},
	{"its name inside something else", "SELECT toStartOfMonth(at) AS m, formatDateTime(m, '%Y-%m') AS label, count() FROM clicks GROUP BY m", nil},
	{"in a time zone, which refuses a month", "SELECT toTimeZone(toStartOfHour(at), 'UTC') AS m, count() FROM clicks GROUP BY m", nil},
	{"added to", "SELECT toStartOfMonth(at) + 1 AS m, count() FROM clicks GROUP BY m", nil},
	{"of another one", "SELECT toStartOfYear(toStartOfMonth(at)) AS y, count() FROM clicks GROUP BY y", nil},
	{"of another one's name", "SELECT toStartOfMonth(at) AS m, toStartOfYear(m) AS y, count() FROM clicks GROUP BY m, y", nil},
	{"two units of one column", "SELECT toStartOfMonth(at) AS m, toStartOfYear(at) AS y, count() FROM clicks GROUP BY m, y", nil},
	{"named in WITH", "WITH toStartOfMonth(at) AS m SELECT m, count() FROM clicks GROUP BY m", nil},
	{"gaps that are filled in", "SELECT toStartOfMonth(at) AS m, count() FROM clicks GROUP BY m ORDER BY m WITH FILL STEP INTERVAL 1 MONTH", nil},
	{"gaps that are filled in outside", "SELECT * FROM (SELECT toStartOfMonth(at) AS m, count() FROM clicks GROUP BY m) ORDER BY m WITH FILL STEP INTERVAL 1 MONTH", nil},
	{"other ways", "SELECT toYYYYMM(at) AS a, toDate(at) AS b, toYear(at) AS c, count() FROM clicks GROUP BY a, b, c", nil},
	{"only in a condition", "SELECT count() FROM clicks WHERE toStartOfMonth(at) > '2020-01-01'", nil},
	{"the current time", "SELECT toStartOfMonth(now()) AS m, count() FROM clicks", nil},
	{"a unit from a column", "SELECT date_trunc(status, at) AS m FROM clicks", nil},
	{"a column of text", "SELECT toStartOfMonth(status) AS m FROM clicks", nil},
}

func TestFindingTimeGrainsInClickHouseSQL(t *testing.T) {
	for _, tt := range clickHouseGrainsFound {
		t.Run(tt.name, func(t *testing.T) {
			if res := Find(ClickHouse, tt.sql, clicks); res.Unreadable != "" {
				t.Fatal(res.Unreadable)
			}
			if got := grainsIn(ClickHouse, tt.sql, clicks); !slices.Equal(got, tt.want) {
				t.Errorf("got\n\t%s\nwant\n\t%s", strings.Join(got, "\n\t"), strings.Join(tt.want, "\n\t"))
			}
		})
	}
}

func TestClickHouseTimeGrainsGoAsFineAsTheirSQL(t *testing.T) {
	for sql, days := range map[string]bool{
		"SELECT toStartOfMonth(day) AS m FROM clicks":                             true,
		"SELECT toStartOfMonth(far_day) AS m FROM clicks":                         true,
		"SELECT toStartOfMonth(toDate(at)) AS m FROM clicks":                      true,
		"SELECT toStartOfMonth(toDateTime(day)) AS m FROM clicks":                 true,
		"SELECT toDate(toStartOfMonth(at)) AS m FROM clicks":                      true,
		"SELECT toStartOfMonth(at)::Date AS m FROM clicks":                        true,
		"SELECT toStartOfMonth(at) AS m, toDate(m) AS d FROM clicks":              true,
		"SELECT toDate(at) AS d, toStartOfMonth(d) AS m FROM clicks":              true,
		"SELECT toStartOfMonth(myFunction(at)) AS m FROM clicks":                  true,
		"SELECT toStartOfMonth(at) AS m FROM clicks":                              false,
		"SELECT toStartOfMonth(at_ms) AS m FROM clicks":                           false,
		"SELECT toStartOfMonth(toTimeZone(at, 'UTC')) AS m FROM clicks":           false,
		"SELECT toStartOfMonth(at)::DateTime AS m FROM clicks":                    false,
		"SELECT toStartOfMonth(toDateTime(at)) AS m FROM clicks":                  false,
		"SELECT toStartOfMonth(x) AS m FROM (SELECT at AS x FROM clicks)":         false,
		"SELECT toStartOfMonth(max(at)) AS m, status FROM clicks GROUP BY status": false,
	} {
		targets := Find(ClickHouse, sql, clicks).Targets
		if len(targets) != 1 {
			t.Errorf("%s: %d targets", sql, len(targets))
			continue
		}
		if got := !slices.Contains(targets[0].Units, Hour); got != days {
			t.Errorf("%s: only days is %v", sql, got)
		}
	}
}

func TestApplyingATimeGrainToClickHouseSQL(t *testing.T) {
	for _, tt := range []struct {
		sql  string
		unit Unit
		want string
	}{
		{"SELECT toStartOfMonth(at) AS m, count() FROM clicks GROUP BY toStartOfMonth( at )", Week, "SELECT toMonday(at) AS m, count() FROM clicks GROUP BY toMonday(at)"},
		{"SELECT toStartOfMonth(at) AS m FROM clicks", Second, "SELECT date_trunc('second', at) AS m FROM clicks"},
		{"SELECT toMonday(at, 'UTC') AS m FROM clicks", Day, "SELECT toStartOfDay(at, 'UTC') AS m FROM clicks"},
		{"SELECT toStartOfWeek(o.at, 1, 'UTC') AS m FROM clicks o", Quarter, "SELECT toStartOfQuarter(o.at, 'UTC') AS m FROM clicks o"},
		{"SELECT toStartOfWeek(at, 1) AS m FROM clicks", Hour, "SELECT toStartOfHour(at) AS m FROM clicks"},
		{"SELECT toStartOfInterval(at, INTERVAL 15 MINUTE, 'UTC') AS m FROM clicks", Minute, "SELECT toStartOfMinute(at, 'UTC') AS m FROM clicks"},
		{"SELECT date_trunc('month', at, 'UTC') AS m, count() FROM clicks GROUP BY dateTrunc('MONTH', at, 'UTC')", Year, "SELECT date_trunc('year', at, 'UTC') AS m, count() FROM clicks GROUP BY dateTrunc('year', at, 'UTC')"},
	} {
		targets := Find(ClickHouse, tt.sql, clicks).Targets
		if len(targets) != 1 {
			t.Errorf("%s: %d targets", tt.sql, len(targets))
			continue
		}
		applied, err := Apply(ClickHouse, tt.sql, clicks, []Value{{Targets: []string{targets[0].Key}, Grain: tt.unit}}, time.Now(), time.UTC)
		if err != nil || applied.SQL != tt.want {
			t.Errorf("got  %s, %v\nwant %s", applied.SQL, err, tt.want)
		}
	}
}

// Every grain that's found runs by every unit it's offered, and by its own unit
// gives the same as the SQL on its own.
func TestClickHouseRunsEveryTimeGrain(t *testing.T) {
	clickhousetest.OnEach(t, func(t *testing.T, db *clickhousetest.Database) {
		cfg := clicksOn(t, db)
		for _, tt := range clickHouseGrainsFound {
			for _, target := range Find(ClickHouse, tt.sql, clicks).Targets {
				if target.Kind != Grain {
					continue
				}
				run := func(unit Unit) string {
					t.Helper()
					applied, err := Apply(ClickHouse, tt.sql, clicks, []Value{{Targets: []string{target.Key}, Grain: unit}}, time.Now(), time.UTC)
					if err != nil {
						t.Fatal(err)
					}
					// ClickHouse can give a day as 2026-01-01 or 2026-01-01 00:00:00.
					rows, err := asked(t, cfg, Applied{SQL: "SELECT count(), groupBitXor(cityHash64(toString(tuple(*)))) FROM (" + applied.SQL + ")"}, time.UTC)
					if err != nil {
						t.Errorf("by %s: %s: %v", unit, applied.SQL, err)
					}
					return rows
				}
				for _, unit := range target.Units {
					got := run(unit)
					if unit != target.WrittenGrain || strings.HasPrefix(target.WrittenSQL, "toStartOfInterval") {
						continue
					}
					want, err := asked(t, cfg, Applied{SQL: "SELECT count(), groupBitXor(cityHash64(toString(tuple(*)))) FROM (" + tt.sql + ")"}, time.UTC)
					if err != nil || got != want {
						t.Errorf("%s by %s: got %s, want %s, %v", tt.sql, unit, got, want, err)
					}
				}
			}
		}
	})
}

// Whatever the unit, every row is counted once, and in the right place.
func TestClickHouseTimeGrainsKeepEveryRow(t *testing.T) {
	clickhousetest.OnEach(t, func(t *testing.T, db *clickhousetest.Database) {
		cfg := clicksOn(t, db)
		for _, call := range []string{"toStartOfMonth(%s)", "toStartOfWeek(%s, 1)", "toStartOfWeek(%s)", "toStartOfInterval(%s, INTERVAL 1 MONTH)", "date_trunc('month', %s)", "toMonday(%s, 'Asia/Tokyo')"} {
			for column, days := range map[string]bool{"at": false, "at_ms": false, "day": true, "far_day": true} {
				// A date has no time zone, and 24.8 refuses a Date32 in these.
				if days && strings.Contains(call, "Tokyo") || column == "far_day" && (strings.Contains(call, "Interval") || strings.Contains(call, "trunc")) {
					continue
				}
				sql := "SELECT " + fmt.Sprintf(call, column) + " AS m, count() AS n, min(" + column + ") AS first, max(" + column + ") AS last FROM clicks WHERE " + column + " > '2000-01-01' GROUP BY m"
				target := grainOf(t, sql)
				for _, unit := range target.Units {
					applied, err := Apply(ClickHouse, sql, clicks, []Value{{Targets: []string{target.Key}, Grain: unit}}, time.Now(), time.UTC)
					if err != nil {
						t.Fatal(err)
					}
					zone := "UTC"
					if strings.Contains(call, "Tokyo") || column == "at_ms" {
						zone = "Asia/Tokyo"
					}
					// A day or two is allowed for time zones' own start of day.
					length := map[Unit]int{Second: 1, Minute: 60, Hour: 3600, Day: 86400, Week: 7 * 86400, Month: 31 * 86400, Quarter: 92 * 86400, Year: 366 * 86400}[unit]
					check := fmt.Sprintf(`SELECT sum(n) = (SELECT count(%[1]s) FROM clicks WHERE %[1]s > '2000-01-01'),
						countIf(toDateTime(toString(m), '%[2]s') > toDateTime(first, '%[2]s') OR toDateTime(last, '%[2]s') >= toDateTime(toString(m), '%[2]s') + %[3]d), count() > 1
						FROM (%[4]s)`, column, zone, length, applied.SQL)
					if days {
						check = strings.NewReplacer("toDateTime(first, 'UTC')", "toDateTime(toString(first), 'UTC')", "toDateTime(last, 'UTC')", "toDateTime(toString(last), 'UTC')").Replace(check)
					}
					if got, err := asked(t, cfg, Applied{SQL: check}, time.UTC); err != nil || got != `[["1","0","1"]]` {
						t.Errorf("%s\n%s, %v", applied.SQL, got, err)
					}
				}
			}
		}
	})
}

func grainOf(t *testing.T, sql string) Target {
	t.Helper()
	for _, target := range Find(ClickHouse, sql, clicks).Targets {
		if target.Kind == Grain {
			return target
		}
	}
	t.Fatalf("no time grain in %s", sql)
	return Target{}
}
