package filters

import (
	"errors"
	"strings"
	"testing"
)

// describeGrain writes a time grain as place | column | unit | SQL | the units
// as written. A unit Glint has no word for is ?.
func describeGrain(sql string, t Target) string {
	unit := string(t.WrittenGrain)
	if unit == "" {
		unit = "?"
	}
	var units []string
	for _, span := range t.Conditions {
		units = append(units, sql[span.Start:span.End])
	}
	return strings.Join([]string{t.Place, t.Column, unit, t.WrittenSQL, strings.Join(units, " ")}, " | ")
}

// grainsIn describes the time grains found in sql.
func grainsIn(dialect Dialect, sql string, tables Tables) []string {
	var got []string
	for _, t := range Find(dialect, sql, tables).Targets {
		if t.Kind == Grain {
			got = append(got, describeGrain(sql, t))
		}
	}
	return got
}

func TestFindingTimeGrains(t *testing.T) {
	tests := []struct {
		name string
		sql  string
		want []string
	}{
		{
			name: "in the list, grouped by its number",
			sql:  `SELECT date_trunc('month', created_at) AS month, sum(total) FROM orders GROUP BY 1 ORDER BY 1`,
			want: []string{"main query | created_at | month | date_trunc('month', created_at) | 'month'"},
		},
		{
			name: "in the list, GROUP BY, and ORDER BY, as one",
			sql: `SELECT date_trunc('week', o.created_at) AS week, count(*) FROM orders o
				GROUP BY date_trunc('week', o.created_at) ORDER BY date_trunc('week', o.created_at) DESC`,
			want: []string{"main query | o.created_at | week | date_trunc('week', o.created_at) | 'week' 'week' 'week'"},
		},
		{
			name: "however it's spaced and capitalized",
			sql: `SELECT DATE_TRUNC( 'Month' , O.Created_At ) AS month, count(*) FROM orders o
				GROUP BY date_trunc('month', o.created_at)`,
			want: []string{"main query | O.Created_At | month | DATE_TRUNC( 'Month' , O.Created_At ) | 'Month' 'month'"},
		},
		{
			name: "cast to a date",
			sql:  `SELECT date_trunc('day', created_at)::date AS day, count(*) FROM orders GROUP BY 1`,
			want: []string{"main query | created_at | day | date_trunc('day', created_at) | 'day'"},
		},
		{
			name: "in a time zone, both ways",
			sql: `SELECT date_trunc('quarter', created_at AT TIME ZONE 'Europe/Paris') AS local,
				date_trunc('year', ordered_on, 'Europe/Paris') AT TIME ZONE 'UTC' AS other FROM orders`,
			want: []string{
				"main query | created_at AT TIME ZONE 'Europe/Paris' | quarter | date_trunc('quarter', created_at AT TIME ZONE 'Europe/Paris') | 'quarter'",
				"main query | ordered_on | year | date_trunc('year', ordered_on, 'Europe/Paris') | 'year'",
			},
		},
		{
			name: "of a column that's cast",
			sql:  `SELECT date_trunc('month', created_at::date) AS month FROM orders GROUP BY 1`,
			want: []string{"main query | created_at::date | month | date_trunc('month', created_at::date) | 'month'"},
		},
		{
			name: "in a window, with a running total",
			sql: `SELECT date_trunc('month', created_at) AS month,
				sum(count(*)) OVER (ORDER BY date_trunc('month', created_at)) AS so_far
				FROM orders GROUP BY 1`,
			want: []string{"main query | created_at | month | date_trunc('month', created_at) | 'month' 'month'"},
		},
		{
			name: "in a named window",
			sql: `SELECT date_trunc('month', created_at) AS month, rank() OVER w FROM orders
				WINDOW w AS (PARTITION BY date_trunc('month', created_at) ORDER BY total)`,
			want: []string{"main query | created_at | month | date_trunc('month', created_at) | 'month' 'month'"},
		},
		{
			name: "in a CTE, and in a subquery",
			sql: `WITH monthly AS (SELECT date_trunc('month', created_at) AS month, sum(total) AS total FROM orders GROUP BY 1)
				SELECT m.month, m.total, r.refunds FROM monthly m
				JOIN (SELECT date_trunc('month', created_at) AS month, count(*) AS refunds FROM refunds GROUP BY 1) r ON r.month = m.month`,
			want: []string{
				"CTE monthly | created_at | month | date_trunc('month', created_at) | 'month'",
				"subquery r | created_at | month | date_trunc('month', created_at) | 'month'",
			},
		},
		{
			name: "in each part of a UNION",
			sql: `SELECT date_trunc('month', created_at) AS month FROM orders
				UNION ALL SELECT date_trunc('month', created_at) FROM refunds`,
			want: []string{
				"part 1 of the UNION | created_at | month | date_trunc('month', created_at) | 'month'",
				"part 2 of the UNION | created_at | month | date_trunc('month', created_at) | 'month'",
			},
		},
		{
			name: "two columns are two",
			sql:  `SELECT date_trunc('month', created_at) AS made, date_trunc('month', ordered_on) AS ordered, count(*) FROM orders GROUP BY 1, 2`,
			want: []string{
				"main query | created_at | month | date_trunc('month', created_at) | 'month'",
				"main query | ordered_on | month | date_trunc('month', ordered_on) | 'month'",
			},
		},
		{
			name: "a unit Glint has no word for is still offered",
			sql:  `SELECT date_trunc('decade', created_at) AS decade, count(*) FROM orders GROUP BY 1`,
			want: []string{"main query | created_at | ? | date_trunc('decade', created_at) | 'decade'"},
		},
		{
			name: "by hour, minute, and second",
			sql: `SELECT date_trunc('hour', created_at) AS a FROM orders UNION ALL SELECT date_trunc('minute', created_at) FROM orders
				UNION ALL SELECT date_trunc('second', created_at) FROM orders`,
			want: []string{
				"part 1 of the UNION | created_at | hour | date_trunc('hour', created_at) | 'hour'",
				"part 2 of the UNION | created_at | minute | date_trunc('minute', created_at) | 'minute'",
				"part 3 of the UNION | created_at | second | date_trunc('second', created_at) | 'second'",
			},
		},
		{
			name: "made text, whole",
			sql:  `SELECT date_trunc('month', created_at)::text AS month, count(*) FROM orders GROUP BY 1`,
			want: []string{"main query | created_at | month | date_trunc('month', created_at) | 'month'"},
		},
		{
			name: "not cut short by a cast, which would give many days one label",
			sql:  `SELECT date_trunc('month', created_at)::varchar(7) AS month, count(*) FROM orders GROUP BY 1`,
		},
		{
			name: "not cast to a time of day",
			sql:  `SELECT date_trunc('hour', created_at)::time AS hour, count(*) FROM orders GROUP BY 1`,
		},
		{
			name: "not of what's truncated already",
			sql:  `SELECT date_trunc('month', date_trunc('week', created_at)) AS month, count(*) FROM orders GROUP BY 1`,
		},
		{
			name: "a column of a CTE, whose type isn't known",
			sql:  `WITH o AS (SELECT * FROM orders) SELECT date_trunc('month', paid_at) AS month FROM o GROUP BY 1`,
			want: []string{"main query | paid_at | month | date_trunc('month', paid_at) | 'month'"},
		},
		{
			name: "not inside another function, even if it's also by itself",
			sql: `SELECT to_char(date_trunc('month', created_at), 'YYYY-MM') AS month, count(*) FROM orders
				GROUP BY date_trunc('month', created_at)`,
		},
		{
			name: "not with something added",
			sql:  `SELECT date_trunc('month', created_at) + interval '1 month' AS next, count(*) FROM orders GROUP BY 1`,
		},
		{
			name: "not counted",
			sql:  `SELECT count(DISTINCT date_trunc('day', created_at)) AS days FROM orders`,
		},
		{
			name: "not two units for one column",
			sql:  `SELECT date_trunc('month', created_at) AS month, date_trunc('year', created_at) AS year, count(*) FROM orders GROUP BY 1, 2`,
		},
		{
			name: "not in a condition, which is a filter's",
			sql:  `SELECT count(*) FROM orders WHERE date_trunc('month', created_at) = '2026-01-01' HAVING date_trunc('day', max(created_at)) > '2026-01-01'`,
		},
		{
			name: "not of the current time",
			sql:  `SELECT date_trunc('month', now()) AS month, count(*) FROM orders`,
		},
		{
			name: "not of text or a number",
			sql:  `SELECT date_trunc('month', status) AS a, date_trunc('month', total) AS b FROM orders`,
		},
		{
			name: "not a unit that isn't written",
			sql:  `SELECT date_trunc(status, created_at) AS a, date_trunc('mon' || 'th', created_at) AS b FROM orders`,
		},
		{
			name: "not two columns in one",
			sql:  `SELECT date_trunc('month', coalesce(created_at, ordered_on)) AS month FROM orders`,
		},
		{
			name: "a condition's stays out of it",
			sql:  `SELECT date_trunc('month', created_at) AS month, count(*) FROM orders WHERE created_at >= date_trunc('year', now()) GROUP BY 1`,
			want: []string{"main query | created_at | month | date_trunc('month', created_at) | 'month'"},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := grainsIn(Postgres, tt.sql, orders)
			if strings.Join(got, "\n") != strings.Join(tt.want, "\n") {
				t.Errorf("found\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(tt.want, "\n"))
			}
		})
	}
}

func TestTimeGrainsComeAfterConditions(t *testing.T) {
	sql := `SELECT date_trunc('month', created_at) AS month, count(*) FROM orders WHERE status = 'paid' AND created_at >= '2026-01-01' GROUP BY 1`
	var got []string
	for _, target := range Find(Postgres, sql, orders).Targets {
		got = append(got, string(target.Kind)+" "+target.Key)
	}
	want := "text main/where/status, date main/where/created_at, grain main/grain/created_at"
	if strings.Join(got, ", ") != want {
		t.Errorf("found %s, want %s", strings.Join(got, ", "), want)
	}
}

func TestTimeGrainsKeepTheirKeys(t *testing.T) {
	before := `SELECT date_trunc('month', o.created_at) AS month FROM orders o GROUP BY 1`
	after := `-- by week now
SELECT  DATE_TRUNC('week',  o.created_at) AS week, count(*)
FROM orders o WHERE o.status = 'paid' GROUP BY date_trunc('week', o.created_at)`
	a, b := Find(Postgres, before, orders).Targets, Find(Postgres, after, orders).Targets
	if len(a) != 1 || len(b) != 2 || a[0].Key != b[1].Key {
		t.Errorf("keys differ: %+v and %+v", a, b)
	}
}

// TestTimeGrainsGoAsFineAsTheirSQL checks the finest unit each time grain is
// offered: a day where hours would be lost, and otherwise a second.
func TestTimeGrainsGoAsFineAsTheirSQL(t *testing.T) {
	tests := []struct {
		dialect Dialect
		grain   string
		want    Unit
	}{
		{Postgres, "date_trunc('month', created_at)", Second},
		{Postgres, "date_trunc('month', created_at, 'Europe/Paris')", Second},
		{Postgres, "date_trunc('month', created_at AT TIME ZONE 'Europe/Paris') AT TIME ZONE 'Europe/Paris'", Second},
		{Postgres, "date_trunc('month', created_at::timestamp)::timestamptz", Second},
		{Postgres, "date_trunc('month', created_at)::text", Second},
		{Postgres, "date_trunc('month', min(created_at))", Second},
		{Postgres, "date_trunc('month', nowhere)", Second},
		{Postgres, "date_trunc('month', ordered_on)", Day},
		{Postgres, "date_trunc('month', ordered_on::timestamp)", Day},
		{Postgres, "date_trunc('month', created_at::date)", Day},
		{Postgres, "date_trunc('month', date(created_at))", Day},
		{Postgres, "date_trunc('month', start_of(created_at))", Day},
		{Postgres, "date_trunc('month', created_at)::date", Day},
		{Postgres, "date(date_trunc('month', created_at))", Day},
		{Postgres, "date_trunc('month', created_at)::date::timestamp", Day},
		{Postgres, "date_trunc('month', created_at), date_trunc('month', created_at)::date", Day},

		{BigQuery, "TIMESTAMP_TRUNC(created_at, MONTH)", Second},
		{BigQuery, "TIMESTAMP_TRUNC(created_at, MONTH, 'Asia/Tokyo')", Second},
		{BigQuery, "DATETIME_TRUNC(local_at, MONTH)", Second},
		{BigQuery, "DATETIME_TRUNC(DATETIME(created_at, 'Asia/Tokyo'), MONTH)", Second},
		{BigQuery, "DATE_TRUNC(created_at, MONTH)", Second},
		{BigQuery, "TIMESTAMP_TRUNC(nowhere, MONTH)", Second},
		{BigQuery, "DATE_TRUNC(nowhere, HOUR)", Second},
		{BigQuery, "CAST(TIMESTAMP_TRUNC(created_at, MONTH) AS STRING)", Second},
		{BigQuery, "DATE_TRUNC(ordered_on, MONTH)", Day},
		{BigQuery, "DATE_TRUNC(nowhere, MONTH)", Day},
		{BigQuery, "DATE_TRUNC(DATE(created_at), MONTH)", Day},
		{BigQuery, "TIMESTAMP_TRUNC(TIMESTAMP(ordered_on), MONTH)", Day},
		{BigQuery, "DATE_TRUNC(CAST(created_at AS DATE), MONTH)", Day},
		{BigQuery, "DATE(TIMESTAMP_TRUNC(created_at, MONTH), 'Asia/Tokyo')", Day},
		{BigQuery, "CAST(TIMESTAMP_TRUNC(created_at, MONTH) AS DATE)", Day},
	}
	for _, tt := range tests {
		t.Run(string(tt.dialect)+" "+tt.grain, func(t *testing.T) {
			sql, tables := "SELECT "+tt.grain+" FROM orders", orders
			if tt.dialect == BigQuery {
				sql, tables = "SELECT "+tt.grain+" FROM shop.orders", shop
			}
			targets := Find(tt.dialect, sql, tables).Targets
			if len(targets) != 1 || targets[0].Kind != Grain {
				t.Fatalf("found %+v", targets)
			}
			if got := targets[0].Units; got[0] != tt.want || got[len(got)-1] != Year {
				t.Errorf("offers %v, want them from %s", got, tt.want)
			}
			// An hour is refused where it isn't offered.
			_, err := Apply(tt.dialect, sql, tables, []Value{{Targets: []string{targets[0].Key}, Grain: Hour}}, now, newYork)
			if refused := err != nil; refused != (tt.want == Day) {
				t.Errorf("by hour gave %v", err)
			}
		})
	}
}

func TestApplyingATimeGrain(t *testing.T) {
	sql := `SELECT date_trunc('month', o.created_at) AS month, sum(o.total) AS total
FROM orders o WHERE o.created_at >= '2026-01-01' AND note = 'by ''month'''
GROUP BY date_trunc('month', o.created_at) ORDER BY date_trunc('month', o.created_at)`
	key := "main/grain/o . created_at"
	for _, unit := range grainUnits {
		t.Run(string(unit), func(t *testing.T) {
			applied, err := Apply(Postgres, sql, orders, []Value{{Targets: []string{key}, Grain: unit}}, now, newYork)
			if err != nil {
				t.Fatal(err)
			}
			want := strings.ReplaceAll(sql, "date_trunc('month'", "date_trunc('"+string(unit)+"'")
			if applied.SQL != want || len(applied.Params) != 0 {
				t.Errorf("got %d parameters and\n%s\nwant none and\n%s", len(applied.Params), applied.SQL, want)
			}
		})
	}

	t.Run("with a filter beside it", func(t *testing.T) {
		applied, err := Apply(Postgres, sql, orders, []Value{
			{Targets: []string{key}, Grain: Week},
			{Targets: []string{"main/where/o . created_at"}, Range: since("2026-06-01")},
		}, now, newYork)
		if err != nil {
			t.Fatal(err)
		}
		want := `SELECT date_trunc('week', o.created_at) AS month, sum(o.total) AS total
FROM orders o WHERE (o.created_at >= $1) AND note = 'by ''month'''
GROUP BY date_trunc('week', o.created_at) ORDER BY date_trunc('week', o.created_at)`
		if applied.SQL != want || len(applied.Params) != 1 {
			t.Errorf("got %d parameters and\n%s\nwant 1 and\n%s", len(applied.Params), applied.SQL, want)
		}
	})

	t.Run("several at once", func(t *testing.T) {
		sql := `WITH a AS (SELECT date_trunc('month', created_at) AS m FROM orders GROUP BY 1),
b AS (SELECT date_trunc('month', created_at) AS m FROM refunds GROUP BY 1) SELECT * FROM a JOIN b USING (m)`
		applied, err := Apply(Postgres, sql, orders, []Value{{Targets: []string{"main/cte:a/grain/created_at", "main/cte:b/grain/created_at"}, Grain: Year}}, now, newYork)
		if err != nil {
			t.Fatal(err)
		}
		if want := strings.ReplaceAll(sql, "'month'", "'year'"); applied.SQL != want {
			t.Errorf("got\n%s\nwant\n%s", applied.SQL, want)
		}
	})
}

func TestTimeGrainsThatCantBeApplied(t *testing.T) {
	sql := `SELECT date_trunc('month', created_at) AS month, count(*) FROM orders WHERE status = 'paid' GROUP BY 1`
	grain, status := "main/grain/created_at", "main/where/status"
	tests := []struct {
		name  string
		value Value
		want  string
	}{
		{"a unit Glint doesn't offer", Value{Name: "Group by", Targets: []string{grain}, Grain: "decade"}, "The filter “Group by” needs a unit of time, from second to year."},
		{"SQL for a unit", Value{Targets: []string{grain}, Grain: "month', now()) --"}, "A filter needs a unit of time, from second to year."},
		{"any", Value{Name: "Group by", Targets: []string{grain}, Any: true}, "The filter “Group by” can't change how created_at is grouped in the main query. A time grain takes a unit of time, such as day or month."},
		{"a period", Value{Targets: []string{grain}, Range: since("2026-01-01")}, "A filter can't change how created_at is grouped in the main query. A time grain takes a unit of time, such as day or month."},
		{"text", Value{Targets: []string{grain}, Text: &TextValues{Values: []string{"month"}}}, "A filter can't change how created_at is grouped in the main query. A time grain takes a unit of time, such as day or month."},
		{"a unit for a condition", Value{Name: "Group by", Targets: []string{status}, Grain: Week}, "The filter “Group by” is a time grain, and what it changes on status in the main query is a condition, which a unit of time can't change."},
		{"a grain that's gone", Value{Targets: []string{"main/grain/ordered_on"}, Grain: Week}, "A filter's conditions aren't in the SQL any more. Edit the filter, or put the conditions back."},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			_, err := Apply(Postgres, sql, orders, []Value{tt.value}, now, newYork)
			var e *Error
			if !errors.As(err, &e) || e.Message != tt.want {
				t.Errorf("got %v, want %s", err, tt.want)
			}
		})
	}
}

func TestAnHourOfADateIsRefused(t *testing.T) {
	sql := `SELECT date_trunc('month', created_at)::date AS month, count(*) FROM orders GROUP BY 1`
	_, err := Apply(Postgres, sql, orders, []Value{{Name: "Group by", Targets: []string{"main/grain/created_at"}, Grain: Hour}}, now, newYork)
	const want = "The filter “Group by” can't show created_at by hour in the main query, because the SQL has only days there, with no time. Choose day, or longer."
	var e *Error
	if !errors.As(err, &e) || e.Message != want {
		t.Errorf("got %v, want %s", err, want)
	}
}

func TestEveryDatabaseHasAWordForEveryUnit(t *testing.T) {
	for dialect, words := range unitWords {
		for _, unit := range grainUnits {
			if words[unit] == "" {
				t.Errorf("%s has no word for %s", dialect, unit)
			}
		}
	}
}

func TestFindingTimeGrainsInGoogleSQL(t *testing.T) {
	tests := []struct {
		name string
		sql  string
		want []string
	}{
		{
			name: "a timestamp, grouped by its number",
			sql:  "SELECT TIMESTAMP_TRUNC(created_at, MONTH) AS month, COUNT(*) AS orders FROM shop.orders GROUP BY 1 ORDER BY 1",
			want: []string{"main query | created_at | month | TIMESTAMP_TRUNC(created_at, MONTH) | MONTH"},
		},
		{
			name: "in the list, GROUP BY, and ORDER BY, as one",
			sql: "SELECT DATE_TRUNC(o.ordered_on, quarter) AS q, COUNT(*) FROM shop.orders o\n" +
				"GROUP BY DATE_TRUNC(o.ordered_on, QUARTER) ORDER BY date_trunc(O.ordered_on, QUARTER)",
			want: []string{"main query | o.ordered_on | quarter | DATE_TRUNC(o.ordered_on, quarter) | quarter QUARTER QUARTER"},
		},
		{
			name: "weeks from Monday",
			sql:  "SELECT DATE_TRUNC(ordered_on, WEEK(MONDAY)) AS a, DATETIME_TRUNC(local_at, ISOWEEK) AS b FROM shop.orders",
			want: []string{
				"main query | ordered_on | week | DATE_TRUNC(ordered_on, WEEK(MONDAY)) | WEEK(MONDAY)",
				"main query | local_at | week | DATETIME_TRUNC(local_at, ISOWEEK) | ISOWEEK",
			},
		},
		{
			name: "a week from Sunday is still offered",
			sql:  "SELECT DATE_TRUNC(ordered_on, WEEK) AS week, COUNT(*) FROM shop.orders GROUP BY 1",
			want: []string{"main query | ordered_on | ? | DATE_TRUNC(ordered_on, WEEK) | WEEK"},
		},
		{
			name: "in a time zone, turned into a date",
			sql:  "SELECT DATE(TIMESTAMP_TRUNC(created_at, DAY, 'Asia/Tokyo'), 'Asia/Tokyo') AS day, CAST(TIMESTAMP_TRUNC(created_at, DAY, 'Asia/Tokyo') AS DATE) FROM shop.orders",
			want: []string{"main query | created_at | day | TIMESTAMP_TRUNC(created_at, DAY, 'Asia/Tokyo') | DAY DAY"},
		},
		{
			name: "of a column turned into a date",
			sql:  "SELECT DATE_TRUNC(DATE(created_at), YEAR) AS year FROM shop.orders GROUP BY 1",
			want: []string{"main query | DATE(created_at) | year | DATE_TRUNC(DATE(created_at), YEAR) | YEAR"},
		},
		{
			name: "in a window",
			sql: "SELECT DATE_TRUNC(ordered_on, MONTH) AS month, SUM(COUNT(*)) OVER (ORDER BY DATE_TRUNC(ordered_on, MONTH)) AS so_far\n" +
				"FROM shop.orders GROUP BY 1",
			want: []string{"main query | ordered_on | month | DATE_TRUNC(ordered_on, MONTH) | MONTH MONTH"},
		},
		{
			name: "in a CTE and a subquery",
			sql: "WITH monthly AS (SELECT DATE_TRUNC(ordered_on, MONTH) AS month FROM shop.orders GROUP BY 1)\n" +
				"SELECT * FROM monthly JOIN (SELECT DATE_TRUNC(ordered_on, MONTH) AS month FROM shop.orders) AS r USING (month)",
			want: []string{
				"CTE monthly | ordered_on | month | DATE_TRUNC(ordered_on, MONTH) | MONTH",
				"subquery r | ordered_on | month | DATE_TRUNC(ordered_on, MONTH) | MONTH",
			},
		},
		{
			name: "not inside another function",
			sql:  "SELECT FORMAT_DATE('%Y-%m', DATE_TRUNC(ordered_on, MONTH)) AS month, COUNT(*) FROM shop.orders GROUP BY DATE_TRUNC(ordered_on, MONTH)",
		},
		{
			name: "by hour, minute, and second",
			sql:  "SELECT TIMESTAMP_TRUNC(created_at, HOUR) AS a, DATETIME_TRUNC(local_at, minute) AS b, DATE_TRUNC(paid_at, SECOND) AS c FROM shop.orders",
			want: []string{
				"main query | created_at | hour | TIMESTAMP_TRUNC(created_at, HOUR) | HOUR",
				"main query | local_at | minute | DATETIME_TRUNC(local_at, minute) | minute",
				"main query | paid_at | second | DATE_TRUNC(paid_at, SECOND) | SECOND",
			},
		},
		{
			name: "not cut short by a cast",
			sql: "SELECT CAST(TIMESTAMP_TRUNC(created_at, MONTH) AS STRING FORMAT 'YYYY-MM') AS a,\n" +
				"CAST(DATE_TRUNC(ordered_on, MONTH) AS STRING(7)) AS b FROM shop.orders",
		},
		{
			name: "not of what's truncated already",
			sql:  "SELECT DATE_TRUNC(DATE_TRUNC(ordered_on, WEEK), MONTH) AS month FROM shop.orders",
		},
		{
			name: "not two units for one column",
			sql:  "SELECT DATE_TRUNC(ordered_on, MONTH) AS month, DATE_TRUNC(ordered_on, YEAR) AS year FROM shop.orders",
		},
		{
			name: "not in a condition, nor of the current time",
			sql:  "SELECT DATE_TRUNC(CURRENT_DATE(), MONTH) AS now, COUNT(*) FROM shop.orders WHERE DATE_TRUNC(ordered_on, MONTH) = '2026-01-01'",
		},
		{
			name: "not of text",
			sql:  "SELECT DATE_TRUNC(status, MONTH) AS month FROM shop.orders",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := grainsIn(BigQuery, tt.sql, shop)
			if strings.Join(got, "\n") != strings.Join(tt.want, "\n") {
				t.Errorf("found\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(tt.want, "\n"))
			}
		})
	}
}

func TestApplyingATimeGrainToGoogleSQL(t *testing.T) {
	sql := "SELECT TIMESTAMP_TRUNC(created_at, MONTH, 'UTC') AS month, COUNT(*) AS orders FROM shop.orders\n" +
		"WHERE status = 'MONTH' GROUP BY TIMESTAMP_TRUNC(created_at, MONTH, 'UTC') ORDER BY 1"
	found := grainsIn(BigQuery, sql, shop)
	if len(found) != 1 {
		t.Fatalf("found %v", found)
	}
	key := "main/grain/created_at"
	for unit, word := range map[Unit]string{Second: "SECOND", Minute: "MINUTE", Hour: "HOUR", Day: "DAY", Week: "WEEK(MONDAY)", Month: "MONTH", Quarter: "QUARTER", Year: "YEAR"} {
		t.Run(string(unit), func(t *testing.T) {
			applied, err := Apply(BigQuery, sql, shop, []Value{{Targets: []string{key}, Grain: unit}}, now, newYork)
			if err != nil {
				t.Fatal(err)
			}
			want := strings.ReplaceAll(sql, "created_at, MONTH,", "created_at, "+word+",")
			if applied.SQL != want || len(applied.Params) != 0 || len(applied.Unsure) != 0 {
				t.Errorf("got\n%s\nwant\n%s", applied.SQL, want)
			}
		})
	}
}
