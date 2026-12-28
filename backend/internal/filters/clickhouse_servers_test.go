package filters

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/falsaffa/glint/backend/internal/source"
	"github.com/falsaffa/glint/backend/internal/source/clickhouse"
	"github.com/falsaffa/glint/backend/internal/source/clickhouse/clickhousetest"
)

// clicksOn makes the table that clicks describes, with rows from the last 14
// months.
func clicksOn(t *testing.T, db *clickhousetest.Database) clickhouse.Config {
	t.Helper()
	db.Exec(t, `CREATE TABLE clicks (
		id UInt64, day Date, far_day Nullable(Date32), at DateTime, at_ms DateTime64(3, 'Asia/Tokyo'), status LowCardinality(String),
		state Enum8('open' = 1, 'closed' = 2), code FixedString(3), ref UUID, ip IPv4, note_day String, total Decimal(12, 2), ratio Float64,
		small_ratio Float32, is_paid Bool, flag UInt8, tags Array(String), props JSON, anything Dynamic, attributes Map(String, String),
		n Nested(key String), place Tuple(country String, city String)
	) ENGINE = MergeTree ORDER BY id`,
		`INSERT INTO clicks
		SELECT number, if(number < 420, today() - number, toDate('2026-01-01') + number - 420) AS day,
			if(number % 7 = 1, NULL, day), toDateTime(day) + number % 5 * 5000 + 11 AS at, toDateTime64(at, 3) + 0.5,
			['paid', 'open', 'late', 'it\'s', 'é'][number % 5 + 1], if(number % 2, 'open', 'closed'), ['US', 'KW', 'a\'b'][number % 3 + 1],
			if(number % 9, generateUUIDv4(), toUUID('61f0c404-5cb3-11e7-907b-a6006ad3dba0')), toIPv4('10.0.0.1'),
			if(number % 4, '2026-01-01', 'a\\b'), number / 4 - 6, number / 10, number / 10, number % 3 = 0, number % 4, ['a', 'b'],
			if(number % 2, '{"page":"/","n":1}', '{"page":"/x","n":"b"}'), if(number % 2, 'a', 'b'), map('plan', if(number % 3, 'pro', 'free')),
			['x'], (if(number % 2, 'KW', 'US'), 'c')
		FROM numbers(460)`)
	return clickhouse.Config{Host: db.Host, Port: db.Port, Database: db.Name, Username: clickhousetest.Username, Password: clickhousetest.Password, SSLMode: "disable"}
}

// asked runs sql with its filters, after asking for the types Glint doesn't know.
func asked(t *testing.T, cfg clickhouse.Config, applied Applied, loc *time.Location) (string, error) {
	t.Helper()
	limits := source.Limits{Duration: 10 * time.Second, Rows: 10000, Bytes: 1 << 24}
	for _, u := range applied.Unsure {
		typ, err := cfg.TypeAsked(t.Context(), u.Ask, limits)
		if err != nil {
			return "", fmt.Errorf("asking with %s: %w", u.Ask, err)
		}
		if TimeType(typ) == source.Unknown {
			return "", u.Not(typ)
		}
		for _, p := range u.Params {
			applied.Params[p].Type = TimeType(typ)
		}
	}
	var params []source.Param
	for _, p := range applied.Params {
		params = append(params, source.Param{Type: p.Type, Format: func(typ source.Type) (source.Value, error) { return p.Format(typ, loc) }})
	}
	res, err := cfg.Query(t.Context(), applied.SQL, params, limits)
	if err != nil {
		return "", err
	}
	out, err := json.Marshal(res.Rows)
	return string(out), err
}

// ownValue is the value a filter starts with, which is the one in the SQL. It's
// false when that isn't in words.
func ownValue(target Target) (Value, bool) {
	v := Value{Targets: []string{target.Key}, Text: target.WrittenText, Number: target.WrittenNumber, Bool: target.WrittenBool}
	if target.Kind == Date {
		if target.Written == nil {
			return v, false
		}
		v.Range = *target.Written
	}
	return v, true
}

// Every filter that Glint finds, set to the value it already has, has to give
// the same rows as the SQL on its own.
func TestClickHouseGivesTheSameRows(t *testing.T) {
	// Older versions don't have these.
	onlyNewest := []string{"today", "is not true"}
	notInClickHouse := []string{"a function Glint doesn't know", "what isn't offered"}
	clickhousetest.OnEach(t, func(t *testing.T, db *clickhousetest.Database) {
		cfg := clicksOn(t, db)
		for _, tt := range clickHouseFinds {
			if slices.Contains(notInClickHouse, tt.name) || db.Port == 1244 && slices.Contains(onlyNewest, tt.name) {
				continue
			}
			for _, target := range Find(ClickHouse, "SELECT id FROM clicks AS o WHERE "+tt.where, clicks).Targets {
				value, ok := ownValue(target)
				if !ok {
					continue
				}
				// On its own, so that the others don't leave out rows that it should.
				sql := "SELECT id FROM clicks AS o WHERE " + target.WrittenSQL + "\nORDER BY id"
				before, err := asked(t, cfg, Applied{SQL: sql}, time.UTC)
				if err != nil {
					t.Errorf("%s: %v", sql, err)
					continue
				}
				applied, err := Apply(ClickHouse, sql, clicks, []Value{value}, time.Now(), time.UTC)
				if err != nil {
					t.Fatal(err)
				}
				after, err := asked(t, cfg, applied, time.UTC)
				switch {
				case err != nil:
					t.Errorf("%s: %v", applied.SQL, err)
				case after != before:
					t.Errorf("%s\ngave %.300s\nand %s\ngave %.300s", sql, before, applied.SQL, after)
				case !strings.Contains(before, `"`):
					t.Errorf("%s has no rows, so it shows nothing", sql)
				}
			}
		}
	})
}

// A date column has whole days, whatever the time zone, and a time column has
// the days of the time zone. ClickHouse compares any two without an error, so
// sending the wrong type would leave out rows and say nothing.
func TestClickHouseDaysInTimeZones(t *testing.T) {
	march := Value{Range: Range{From: &Bound{Value: "2026-03-01", Inclusive: true}, To: &Bound{Value: "2026-04-01"}}}
	const days = "SELECT toDate32('2026-02-20') + number AS d, toDate(d) AS day, CAST(d AS Nullable(Date32)) AS far_day FROM numbers(60)"
	const hours = "SELECT toDateTime('2026-02-26 00:00:00', 'UTC') + number * 1800 AS at, toDateTime64(at, 3, 'Asia/Tokyo') AS at_ms FROM numbers(2000)"
	clickhousetest.OnEach(t, func(t *testing.T, db *clickhousetest.Database) {
		cfg := clicksOn(t, db)
		db.Exec(t, "CREATE TABLE days ENGINE = MergeTree ORDER BY day AS "+days, "CREATE TABLE hours ENGINE = MergeTree ORDER BY at AS "+hours)
		tables := Tables{{"events", ""}: nil, {"events", "days"}: {"day": "Date", "far_day": "Nullable(Date32)"}, {"events", "hours"}: {"at": "DateTime('UTC')", "at_ms": "DateTime64(3, 'Asia/Tokyo')"}}
		for _, zone := range []string{"UTC", "Asia/Tokyo", "America/New_York", "Pacific/Kiritimati", "Asia/Kolkata"} {
			loc, err := time.LoadLocation(zone)
			if err != nil {
				t.Fatal(err)
			}
			ofDays := `[["31","2026-03-01","2026-03-31"]]`
			first := time.Date(2026, 3, 1, 0, 0, 0, 0, loc)
			next := time.Date(2026, 4, 1, 0, 0, 0, 0, loc)
			ofTimes := fmt.Sprintf(`[["%d","%d","%d"]]`, int(next.Sub(first).Minutes())/30, first.Unix(), next.Unix()-1800)
			for sql, want := range map[string]string{
				"SELECT count(), min(day), max(day) FROM days WHERE day >= '2026-01-01'":                                                                ofDays,
				"SELECT count(), min(far_day), max(far_day) FROM days WHERE far_day >= '2026-01-01'":                                                    ofDays,
				"WITH c AS (SELECT day AS x FROM days) SELECT count(), min(x), max(x) FROM c WHERE x >= '2026-01-01'":                                   ofDays,
				"SELECT count(), min(x), max(x) FROM (SELECT far_day AS x FROM days) WHERE x >= '2026-01-01'":                                           ofDays,
				"SELECT count(), min(toDate(day)), max(toDate(day)) FROM days WHERE toDate(day) >= '2026-01-01'":                                        ofDays,
				"SELECT count(), min(toUnixTimestamp(at)), max(toUnixTimestamp(at)) FROM hours WHERE at >= '2026-01-01'":                                ofTimes,
				"SELECT count(), min(toUnixTimestamp(at_ms)), max(toUnixTimestamp(at_ms)) FROM hours PREWHERE at_ms >= '2026-01-01'":                    ofTimes,
				"WITH c AS (SELECT at AS x FROM hours) SELECT count(), min(toUnixTimestamp(x)), max(toUnixTimestamp(x)) FROM c WHERE x >= '2026-01-01'": ofTimes,
			} {
				target := Find(ClickHouse, sql, tables).Targets[0]
				march.Targets = []string{target.Key}
				applied, err := Apply(ClickHouse, sql, tables, []Value{march}, time.Now(), loc)
				if err != nil {
					t.Fatal(err)
				}
				if got, err := asked(t, cfg, applied, loc); err != nil || got != want {
					t.Errorf("%s: %s\ngot %s, %v, want %s", zone, sql, got, err, want)
				}
			}
		}
	})
}

// A filter's value has to be sent so that ClickHouse still finds rows by the
// table's order, or it would read the whole table. ClickHouse doesn't for a
// Decimal, even for total > 2.5 in the SQL.
func TestClickHouseFiltersUseTheIndex(t *testing.T) {
	number := func(v string) Value {
		return Value{Number: &NumberRange{From: &NumberBound{Value: v, Inclusive: true}}}
	}
	text := func(v ...string) Value { return Value{Text: &TextValues{Values: v}} }
	since := Value{Range: Range{From: &Bound{Value: "2026-12-01", Inclusive: true}}}
	clickhousetest.OnEach(t, func(t *testing.T, db *clickhousetest.Database) {
		cfg := clicksOn(t, db)
		for column, test := range map[string]struct {
			condition string
			value     Value
		}{
			"id": {"id > 1", number("3")}, "day": {"day > '2026-01-01'", since}, "at": {"at > '2026-01-01'", since}, "at_ms": {"at_ms > '2026-01-01'", since},
			"status": {"status = 'a'", text("paid", "it's")}, "state": {"state = 'open'", text("open")}, "code": {"code = 'US'", text("US")},
			"ref":   {"ref = '61f0c404-5cb3-11e7-907b-a6006ad3dba0'", text("61f0c404-5cb3-11e7-907b-a6006ad3dba0")},
			"ratio": {"ratio > 1", number("2.5")}, "small_ratio": {"small_ratio > 1", number("2.5")}, "is_paid": {"is_paid", Value{Bool: &BoolValue{Value: true}}},
		} {
			db.Exec(t, "CREATE TABLE by_"+column+" ENGINE = MergeTree ORDER BY "+column+" AS SELECT "+column+" FROM clicks")
			tables := Tables{{"events", ""}: nil, {"events", "by_" + column}: clicks[Table{"events", "clicks"}]}
			sql := "SELECT count() > 0 FROM by_" + column + " WHERE " + test.condition + " SETTINGS force_primary_key = 1"
			test.value.Targets = []string{"main/where/" + column}
			applied, err := Apply(ClickHouse, sql, tables, []Value{test.value}, time.Now(), time.UTC)
			if err != nil {
				t.Fatal(err)
			}
			if got, err := asked(t, cfg, applied, time.UTC); err != nil || got != `[["1"]]` {
				t.Errorf("%s: got %s, %v", applied.SQL, got, err)
			}
		}
	})
}

// Text goes to ClickHouse and back unchanged, whatever is in it.
func TestClickHouseTextValues(t *testing.T) {
	values := []string{"", " ", "'", "''", `\`, `\'`, `\\'`, `\n`, "\n", "\t", "\r\n", "\x00", "a\x00b", "é", "日本", "🎉", "[1,'a']", "{glint_1}", "%", "--", "/*", "NULL", "null", "a,b", `"`, "`", "$$", "\b\f"}
	clickhousetest.OnEach(t, func(t *testing.T, db *clickhousetest.Database) {
		cfg := clicksOn(t, db)
		db.Exec(t, "CREATE TABLE texts (n UInt32, v String) ENGINE = MergeTree ORDER BY n")
		for i, v := range values {
			db.Exec(t, fmt.Sprintf("INSERT INTO texts SELECT %d, unhex('%x')", i, v))
		}
		apply := func(v TextValues) string {
			t.Helper()
			const sql = "SELECT n FROM texts WHERE v = 'x' ORDER BY n"
			applied, err := Apply(ClickHouse, sql, nil, []Value{{Targets: []string{"main/where/v"}, Text: &v}}, time.Now(), time.UTC)
			if err != nil {
				t.Fatal(err)
			}
			got, err := asked(t, cfg, applied, time.UTC)
			if err != nil {
				t.Errorf("%q: %v", v.Values, err)
			}
			return got
		}
		for i, v := range values {
			if got, want := apply(TextValues{Values: []string{v}}), fmt.Sprintf(`[["%d"]]`, i); got != want {
				t.Errorf("%q: got %s, want %s", v, got, want)
			}
		}
		if got := apply(TextValues{Values: values[1:], Negated: true}); got != `[["0"]]` {
			t.Errorf("all but one: got %s", got)
		}
		if got := apply(TextValues{Values: values}); strings.Count(got, "[") != len(values)+1 {
			t.Errorf("all: got %s", got)
		}
	})
}

// ClickHouse has to say what a column holds, however it's written.
func TestAskingClickHouseForATypeOfTime(t *testing.T) {
	clickhousetest.OnEach(t, func(t *testing.T, db *clickhousetest.Database) {
		cfg := clicksOn(t, db)
		for sql, want := range map[string]string{
			"SELECT 1 FROM (SELECT day AS x FROM clicks) WHERE x > '2026-01-01'":                                                                       "Date",
			"SELECT 1 FROM (SELECT far_day AS x FROM clicks) WHERE x > '2026-01-01'":                                                                   "Nullable(Date32)",
			"SELECT 1 FROM (SELECT at_ms AS x FROM clicks) WHERE x > '2026-01-01'":                                                                     "DateTime64(3, 'Asia/Tokyo')",
			"SELECT toStartOfMonth(at) AS at FROM clicks WHERE at > '2026-01-01'":                                                                      "Date",
			"SELECT 1 FROM clicks GROUP BY status HAVING max(o.at) > '2026-01-01'":                                                                     "",
			"SELECT max(at) AS latest FROM clicks GROUP BY status HAVING latest > '2026-01-01'":                                                        "DateTime",
			"SELECT 1 FROM clicks c LEFT JOIN (SELECT id, day AS x FROM clicks) d ON d.id = c.id WHERE d.x > '2026-01-01' SETTINGS join_use_nulls = 1": "Nullable(Date)",
			"SELECT 1 FROM (SELECT number AS x FROM numbers(3)) WHERE x > '2026-01-01'":                                                                "UInt64",
		} {
			applied, err := Apply(ClickHouse, sql, clicks, []Value{{Targets: []string{Find(ClickHouse, sql, clicks).Targets[0].Key}, Range: Range{From: &Bound{Value: "2026-01-01"}}}}, time.Now(), time.UTC)
			if err != nil {
				t.Fatal(err)
			}
			if len(applied.Unsure) != 1 {
				t.Errorf("%s: got %+v", sql, applied.Unsure)
				continue
			}
			typ, err := cfg.TypeAsked(t.Context(), applied.Unsure[0].Ask, source.Limits{Duration: 5 * time.Second})
			if typ != want || (err != nil) != (want == "") {
				t.Errorf("%s: got %q, %v, want %q", sql, typ, err, want)
			}
		}
	})
}
