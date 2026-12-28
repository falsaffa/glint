package filters

import (
	"errors"
	"slices"
	"strings"
	"testing"
)

var clickHouseReadTables = Tables{
	{"shop", "orders"}:    {"id": "UInt64", "status": "LowCardinality(String)", "paid_at": "Nullable(DateTime)", "total": "Decimal(9, 2)", "odd name": "String"},
	{"shop", "refunds"}:   {"order_id": "UInt64", "amount": "Decimal(9, 2)"},
	{"default", "events"}: {"id": "UInt64", "status": "String"},
	{"shop", ""}:          nil,
}

func TestReadClickHouse(t *testing.T) {
	c, err := ReadCondition(ClickHouse, Table{"shop", "orders"}, "status = 'paid' AND paid_at IS NOT NULL", clickHouseReadTables)
	if err != nil || len(c) != 2 {
		t.Fatal(c, err)
	}
	for _, tt := range []struct {
		sql string
		has bool
	}{
		{"SELECT count() FROM orders WHERE status = 'paid' AND paid_at IS NOT NULL", true},
		{"select count() from shop.orders o final where o.paid_at is not null and 'paid' == o.status settings max_threads = 1", true},
		{"SELECT count() FROM orders WHERE (status = 'paid') AND ((paid_at) IS NOT NULL) AND total > 5", true},
		{"SELECT count() FROM `shop`.\"orders\" WHERE `status` = 'pa\\x69d' AND paid_at IS NOT NULL", true},
		{"SELECT count() FROM orders PREWHERE status = 'paid' WHERE paid_at IS NOT NULL", true},
		{"SELECT countIf(status = 'paid' AND paid_at IS NOT NULL) FROM orders", true},
		{"SELECT sumIf(total, paid_at IS NOT NULL AND status = 'paid') / 2 AS half FROM orders", true},
		{"SELECT quantileIf(0.9)(total, paid_at IS NOT NULL AND status = 'paid') FROM orders", true},
		{"SELECT sum(if(status = 'paid' AND paid_at IS NOT NULL, total, 0)) FROM orders", true},
		{"SELECT multiIf(total > 5, 1, status = 'paid' AND paid_at IS NOT NULL, 2, 3) FROM orders", true},
		{"SELECT sum(status = 'paid' AND paid_at IS NOT NULL ? 1 : 0) FROM orders", true},
		{"SELECT sum(CASE WHEN status = 'paid' AND paid_at IS NOT NULL THEN 1 END) FROM orders", true},
		{"WITH p AS (SELECT * FROM orders WHERE paid_at IS NOT NULL AND status = 'paid') SELECT count() FROM p", true},
		{"WITH 'paid' AS wanted SELECT count() FROM orders WHERE status = wanted AND paid_at IS NOT NULL", true},
		{"SELECT status AS state, count() FROM orders WHERE state = 'paid' AND paid_at IS NOT NULL GROUP BY state", true},
		{"SELECT 1 FROM refunds r JOIN orders o ON o.id = r.order_id AND o.status = 'paid' WHERE o.paid_at IS NOT NULL", true},
		{"SELECT 1 FROM refunds WHERE order_id IN (SELECT id FROM orders WHERE status = 'paid' AND paid_at IS NOT NULL)", true},
		{"SELECT 1 UNION ALL SELECT count() FROM orders WHERE status = 'paid' AND paid_at IS NOT NULL", true},
		{"SELECT count() FROM orders WHERE status = 'paid' AND (paid_at IS NOT NULL AS known)", true},
		{"SELECT count() FROM orders", false},
		{"SELECT count() FROM orders WHERE status = 'paid' OR paid_at IS NOT NULL", false},
		{"SELECT count() FROM orders WHERE NOT (status = 'paid' AND paid_at IS NOT NULL)", false},
		{"SELECT count() FROM orders WHERE status = 'paid' AND paid_at IS NULL", false},
		{"SELECT count() FROM orders WHERE status = 'Paid' AND paid_at IS NOT NULL", false},
		{"SELECT count() FROM orders WHERE status != 'paid' AND paid_at IS NOT NULL", false},
		{"SELECT countIf(status = 'paid'), countIf(paid_at IS NOT NULL) FROM orders", false},
		{"SELECT lower(status) AS status FROM orders WHERE status = 'paid' AND paid_at IS NOT NULL", false},
		{"SELECT 1 FROM orders, default.events e WHERE e.status = 'paid' AND paid_at IS NOT NULL", false},
	} {
		r, ok := Read(ClickHouse, tt.sql, clickHouseReadTables)
		if !ok {
			t.Errorf("couldn't read %s", tt.sql)
			continue
		}
		if got := r.Has(c); got != tt.has {
			t.Errorf("%s: got %t, want %t\nlooked for %q\nin %v", tt.sql, got, tt.has, c, r.groups)
		}
		if !slices.Contains(r.Tables, Table{"shop", "orders"}) {
			t.Errorf("%s: got tables %v", tt.sql, r.Tables)
		}
	}

	// It says nothing about SQL that it can't read all of.
	for _, sql := range []string{
		"SELECT FROM WHERE", "SELECT count() FILTER (WHERE status = 'paid' AND paid_at IS NOT NULL) FROM orders",
	} {
		if r, ok := Read(ClickHouse, sql, clickHouseReadTables); ok {
			t.Errorf("read %s: %v", sql, r)
		}
	}
	r, _ := Read(ClickHouse, "WITH orders AS (SELECT 1) SELECT * FROM orders, nowhere, numbers(5), events", clickHouseReadTables)
	if len(r.Tables) != 0 {
		t.Errorf("got %v", r.Tables)
	}
}

func TestReadFindsEveryKindOfClickHouseCondition(t *testing.T) {
	for _, tt := range [][2]string{
		{"total > 2.5", "2.5 < o.total"},
		{"status IN ('a', 'b')", "o.status in ('a','b')"},
		{"status IN ('a')", "status IN tuple('a')"},
		{"(status = 'a' OR status = 'b')", "'b' = status or status == 'a'"},
		{"status LIKE 'a%'", "o.status like 'a%'"},
		{"total BETWEEN 1 AND 5", "o.total between 1 and 5"},
		{"toDate(paid_at) >= toDate('2026-01-01')", "TODATE(o.paid_at) >= toDate('2026-01-01')"},
		{"paid_at::Date = '2026-01-01'", "'2026-01-01' = CAST(o.paid_at AS Date)"},
		{"paid_at > now() - INTERVAL 1 DAY", "o.paid_at>now()-interval 1 days"},
		{"`odd name` != ''", "o.\"odd name\" <> ''"},
		{"NOT status = 'a'", "not (o.status = 'a')"},
		{"id IN (SELECT order_id FROM refunds WHERE amount > 5)", "o.id in (select r.order_id from shop.refunds as r where 5 < r.amount)"},
		{"status = 'a' = true", "(o.status = 'a') = TRUE"},
		{"has(['a', 'b'], status)", "has( [ 'a','b' ], o.status )"},
	} {
		c, err := ReadCondition(ClickHouse, Table{"shop", "orders"}, tt[0], clickHouseReadTables)
		if err != nil {
			t.Errorf("%s: %v", tt[0], err)
			continue
		}
		r, ok := Read(ClickHouse, "SELECT 1 FROM shop.orders AS o WHERE "+tt[1], clickHouseReadTables)
		// Different SQL that means the same isn't always known to.
		if want := !strings.Contains(tt[1], "tuple"); !ok || r.Has(c) != want {
			t.Errorf("looked for %q\nin %v", c, r.groups)
		}
		// Nothing about it may match a different value.
		other := strings.NewReplacer("'a", "'z", "2.5", "2.6", "5", "6", "2026", "2025", "''", "'z'", "INTERVAL 1", "INTERVAL 2").Replace(tt[0])
		if c, err := ReadCondition(ClickHouse, Table{"shop", "orders"}, other, clickHouseReadTables); err != nil || r.Has(c) {
			t.Errorf("%s: found %s, %v", tt[1], other, err)
		}
	}
}

func TestReadClickHouseConditionTakesOnlyACondition(t *testing.T) {
	table := Table{"shop", "orders"}
	for _, bad := range []string{
		"", " ", "-- nothing", "true) ORDER BY (1", "true) UNION ALL SELECT (1", "true); DROP TABLE orders WHERE (true", "true) GROUP BY (status",
		"true) LIMIT (1", "true) SETTINGS readonly = (0", "true) FORMAT Null --", "true) INTO OUTFILE 'x' --", "status = 'a')", "(status = 'a'",
		"true) AND (true", "true) FORMAT (Null", "id = {id:UInt64}", "true AS x",
	} {
		if c, err := ReadCondition(ClickHouse, table, bad, clickHouseReadTables); !errors.Is(err, ErrNotCondition) {
			t.Errorf("%q: got %q, %v", bad, c, err)
		}
	}
	for _, bad := range []string{
		"status = ", "WHERE status = 'a'", "status = 'a' /*", "status = 'a", "true; DROP TABLE orders", "true ORDER BY 1", "true LIMIT 1", "id = ?", "true FORMAT Null",
	} {
		if c, err := ReadCondition(ClickHouse, table, bad, clickHouseReadTables); err == nil {
			t.Errorf("accepted %q as %q", bad, c)
		}
	}
	for _, good := range []string{
		"status = 'paid'", "status = 'paid' -- not on trial", "status = 'paid' # not on trial", "(status = 'a' OR status = 'b')", "status = ')'", "status = '--'", "/* ( */ total > 5",
		"id IN (SELECT order_id FROM refunds LIMIT 5)", "id IN (SELECT r.order_id AS o FROM refunds AS r)", "status = 'a)' AND `odd name` = '('",
	} {
		if _, err := ReadCondition(ClickHouse, table, good, clickHouseReadTables); err != nil {
			t.Errorf("refused %q: %v", good, err)
		}
	}
}
