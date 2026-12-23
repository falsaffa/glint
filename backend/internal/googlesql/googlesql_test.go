package googlesql

import (
	"strings"
	"sync"
	"testing"
)

func TestReadingStatements(t *testing.T) {
	tests := map[string]bool{
		"SELECT 1":  true,
		"SELECT 1;": true,
		"WITH a AS (SELECT 1 AS x) SELECT x FROM a -- é":                                                     true,
		"SELECT * EXCEPT (a) FROM d.t WHERE x > 1 QUALIFY ROW_NUMBER() OVER (PARTITION BY y ORDER BY z) = 1": true,
		"SELECT * FROM my-project.shop.orders":                                                               true,
		"SELECT * FROM `my-project.shop.events_*`":                                                           true,
		"FROM d.t |> WHERE x > 1 |> AGGREGATE COUNT(*) AS n GROUP BY y":                                      true,
		"INSERT d.t VALUES (1)":                                                                              false,
		"DELETE d.t WHERE TRUE":                                                                              false,
		"CREATE TABLE d.t AS SELECT 1 AS a":                                                                  false,
		"CALL d.p()":                                                                                         false,
		"EXECUTE IMMEDIATE 'DROP TABLE d.t'":                                                                 false,
	}
	for sql, want := range tests {
		// Twice, since the parser forgets its options after one use.
		for range 2 {
			statement, err := Parse(sql)
			if err != nil {
				t.Errorf("%s: %v", sql, err)
			} else if got := IsQuery(statement); got != want {
				t.Errorf("%s: a query is %v, want %v", sql, got, want)
			}
		}
	}
	for _, sql := range []string{"", "SELECT", "SELECT a FROM", "SELECT 1; SELECT 2", "SELECT 1; DROP TABLE d.t", "\x00", strings.Repeat("(", 5000)} {
		if _, err := Parse(sql); err == nil {
			t.Errorf("%.20q was read", sql)
		}
	}
	if _, err := Parse("SELECT 1"); err != nil {
		t.Errorf("the parser stopped working: %v", err)
	}
}

func TestReadingFromSeveralRequests(t *testing.T) {
	var wg sync.WaitGroup
	for range 8 {
		wg.Go(func() {
			for range 50 {
				if _, err := Parse("SELECT a FROM b.c WHERE d >= '2026-01-01' QUALIFY TRUE"); err != nil {
					t.Error(err)
					return
				}
			}
		})
	}
	wg.Wait()
}
