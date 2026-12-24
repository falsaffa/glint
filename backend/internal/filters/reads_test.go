package filters

import (
	"slices"
	"testing"
)

var readTables = Tables{
	{"public", "companies"}:     {"id": "integer", "status": "text", "trial_ends_at": "timestamptz", "country": "text"},
	{"public", "subscriptions"}: {"id": "integer", "company_id": "integer", "canceled_at": "timestamptz"},
	{"shop", "orders"}:          {"id": "INT64", "status": "STRING", "paid_at": "TIMESTAMP"},
	{"my-shop.shop", "orders"}:  {"id": "INT64", "status": "STRING", "paid_at": "TIMESTAMP"},
	{"shop", "refunds"}:         {"order_id": "INT64", "amount": "NUMERIC"},
}

func TestReadFindsConditionsHoweverTheyAreWritten(t *testing.T) {
	const customer = "status = 'active' AND trial_ends_at < now()"
	for _, tt := range []struct {
		name, sql string
		has       bool
	}{
		{"as written", "SELECT count(*) FROM companies WHERE status = 'active' AND trial_ends_at < now()", true},
		{"other order, alias, capitals, and spacing", "select COUNT(*) from public.companies c where c.trial_ends_at<NOW()\n and 'active' = c.status", true},
		{"turned around", "SELECT 1 FROM companies WHERE now() > trial_ends_at AND status = 'active' AND country = 'FR'", true},
		{"in a CTE", "WITH paying AS (SELECT * FROM companies WHERE status = 'active' AND trial_ends_at < now()) SELECT count(*) FROM paying", true},
		{"split between a join and WHERE", "SELECT 1 FROM subscriptions s JOIN companies c ON c.id = s.company_id AND c.status = 'active' WHERE c.trial_ends_at < now()", true},
		{"in FILTER", "SELECT count(*) FILTER (WHERE status = 'active' AND trial_ends_at < now()) FROM companies", true},
		{"in CASE", "SELECT sum(CASE WHEN status = 'active' AND trial_ends_at < now() THEN 1 ELSE 0 END) FROM companies", true},
		{"missing", "SELECT count(*) FROM companies", false},
		{"only part of it", "SELECT count(*) FROM companies WHERE status = 'active'", false},
		{"other value", "SELECT count(*) FROM companies WHERE status = 'trial' AND trial_ends_at < now()", false},
		{"either is enough", "SELECT count(*) FROM companies WHERE status = 'active' OR trial_ends_at < now()", false},
		{"parts in different places", "SELECT (SELECT count(*) FROM companies WHERE status = 'active'), (SELECT count(*) FROM companies WHERE trial_ends_at < now())", false},
	} {
		c, err := ReadCondition(Postgres, Table{"public", "companies"}, customer, readTables)
		if err != nil {
			t.Fatal(err)
		}
		r, ok := Read(Postgres, tt.sql, readTables)
		if !ok {
			t.Fatalf("%s: couldn't read it", tt.name)
		}
		if got := r.Has(c); got != tt.has {
			t.Errorf("%s: got %t, want %t\nlooked for %q\nin %v", tt.name, got, tt.has, c, r.groups)
		}
		if !slices.Contains(r.Tables, Table{"public", "companies"}) {
			t.Errorf("%s: got tables %v", tt.name, r.Tables)
		}
	}
}

func TestReadFindsAConditionOnAnotherTable(t *testing.T) {
	c, err := ReadCondition(Postgres, Table{"public", "companies"},
		"EXISTS (SELECT 1 FROM subscriptions s WHERE s.company_id = companies.id AND s.canceled_at IS NULL)", readTables)
	if err != nil {
		t.Fatal(err)
	}
	r, _ := Read(Postgres, "SELECT count(*) FROM companies co WHERE exists (select 1 from public.subscriptions x where x.company_id = co.id and x.canceled_at is null)", readTables)
	if !r.Has(c) {
		t.Errorf("looked for %q\nin %v", c, r.groups)
	}
	if len(r.Tables) != 2 {
		t.Errorf("got tables %v", r.Tables)
	}
}

func TestReadLeavesOutTablesThatAreNotInTheSchema(t *testing.T) {
	r, _ := Read(Postgres, "WITH companies AS (SELECT 1) SELECT * FROM companies, nowhere", readTables)
	if len(r.Tables) != 0 {
		t.Errorf("got %v", r.Tables)
	}
	for _, dialect := range []Dialect{Postgres, BigQuery} {
		if _, ok := Read(dialect, "SELECT FROM WHERE", readTables); ok {
			t.Errorf("read broken %s SQL", dialect)
		}
	}
}

func TestReadGoogleSQL(t *testing.T) {
	c, err := ReadCondition(BigQuery, Table{"shop", "orders"}, "status = 'paid' AND paid_at IS NOT NULL", readTables)
	if err != nil {
		t.Fatal(err)
	}
	for _, tt := range []struct {
		sql string
		has bool
	}{
		{"SELECT COUNT(*) FROM shop.orders WHERE status = 'paid' AND paid_at IS NOT NULL", true},
		{"select count(*) from `shop.orders` o where o.PAID_AT is not null and 'paid' = o.Status", true},
		{"SELECT COUNT(*) FROM `my-shop.shop.orders` WHERE status = 'paid' AND paid_at IS NOT NULL", true},
		{"SELECT COUNTIF(status = 'paid' AND paid_at IS NOT NULL) FROM shop.orders", true},
		{"SELECT SUM(CASE WHEN status = 'paid' AND paid_at IS NOT NULL THEN 1 END) FROM shop.orders", true},
		{"WITH p AS (SELECT * FROM shop.orders WHERE paid_at IS NOT NULL AND status = 'paid') SELECT COUNT(*) FROM p", true},
		{"SELECT r.amount FROM shop.refunds r JOIN shop.orders o ON o.id = r.order_id AND o.status = 'paid' WHERE o.paid_at IS NOT NULL", true},
		{"SELECT COUNT(*) FROM shop.orders", false},
		{"SELECT COUNT(*) FROM shop.orders WHERE status = 'paid' AND paid_at IS NULL", false},
		{"SELECT COUNT(*) FROM shop.orders WHERE status = 'PAID' AND paid_at IS NOT NULL", false},
	} {
		r, ok := Read(BigQuery, tt.sql, readTables)
		if !ok {
			t.Fatalf("couldn't read %s", tt.sql)
		}
		if got := r.Has(c); got != tt.has {
			t.Errorf("%s: got %t, want %t\nlooked for %q\nin %v", tt.sql, got, tt.has, c, r.groups)
		}
		if !slices.Contains(r.Tables, Table{"shop", "orders"}) {
			t.Errorf("%s: got tables %v", tt.sql, r.Tables)
		}
	}
}

func TestReadConditionTakesOnlyACondition(t *testing.T) {
	for _, dialect := range []Dialect{Postgres, BigQuery} {
		table := Table{"public", "companies"}
		for _, bad := range []string{
			"", "status = ", "true) ORDER BY (1", "true) UNION ALL SELECT (1", "true); DELETE FROM companies WHERE (true",
			"true) GROUP BY (status", "true) LIMIT (1", "WHERE status = 'active'", "status = 'active' /*",
		} {
			if c, err := ReadCondition(dialect, table, bad, readTables); err == nil {
				t.Errorf("%s accepted %q as %q", dialect, bad, c)
			}
		}
		for _, good := range []string{"status = 'active'", "status = 'active' -- not on trial", "(status = 'a' OR status = 'b')"} {
			if _, err := ReadCondition(dialect, table, good, readTables); err != nil {
				t.Errorf("%s refused %q: %v", dialect, good, err)
			}
		}
	}
	if _, err := ReadCondition(Postgres, Table{"public", "companies"}, "id = $1", readTables); err == nil {
		t.Error("accepted a parameter")
	}
}
