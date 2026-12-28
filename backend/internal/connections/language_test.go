package connections

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/falsaffa/glint/backend/internal/filters"
	"github.com/falsaffa/glint/backend/internal/source"
	"github.com/falsaffa/glint/backend/internal/source/bigquery"
	"github.com/falsaffa/glint/backend/internal/source/clickhouse"
	"github.com/falsaffa/glint/backend/internal/source/mongodb"
	"github.com/falsaffa/glint/backend/internal/source/postgres"
)

// TestOnlyLanguagesKnowDialects looks for code that reads or writes a query
// for one kind of database without asking the connection's language. A third
// kind then needs only a language of its own.
func TestOnlyLanguagesKnowDialects(t *testing.T) {
	dialects := regexp.MustCompile(`\bfilters\.(Postgres|BigQuery|ClickHouse|Find|Apply|Read|ReadCondition|QuoteTable)\b`)
	kinds := regexp.MustCompile(`\.\((bigquery|postgres|clickhouse|mongodb)\.Config\)|case (bigquery|postgres|clickhouse|mongodb)\.Config\b`)
	// These are about a connection's settings, or the database's own limits, not its queries.
	settings := map[string]bool{
		"service.go": true, // reads and writes settings in the API
		"store.go":   true, // keeps settings, and their secrets
		"audit.go":   true, // names the settings that changed
		"turns.go":   true, // how many queries at once a database allows
	}
	found := 0
	for _, dir := range []string{"..", "../../cmd"} {
		err := filepath.WalkDir(dir, func(path string, _ os.DirEntry, err error) error {
			if err != nil || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
				return err
			}
			if filepath.Base(filepath.Dir(path)) == "filters" {
				return nil
			}
			code, err := os.ReadFile(path)
			if err != nil {
				return err
			}
			inConnections := filepath.Base(filepath.Dir(path)) == "connections"
			if inConnections && filepath.Base(path) == "language.go" {
				found += len(dialects.FindAll(code, -1))
				return nil
			}
			if dialects.Match(code) {
				t.Errorf("%s reads or writes a query in one dialect. Ask the connection's language, in connections/language.go.", path)
			}
			if inConnections && !settings[filepath.Base(path)] && kinds.Match(code) {
				t.Errorf("%s asks which kind a connection is. Ask its language, in language.go.", path)
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	if found == 0 {
		t.Error("language.go has no dialects: is this test still looking for the right thing?")
	}
}

func TestEachKindHasItsLanguage(t *testing.T) {
	cfg := bigquery.Config{Project: "shop-1"}
	for _, c := range []struct {
		source source.Database
		want   language
	}{
		{postgres.Config{}, postgresSQL{}},
		{cfg, googleSQL{cfg: cfg}},
		{clickhouse.Config{Database: "shop"}, clickHouseSQL{cfg: clickhouse.Config{Database: "shop"}}},
		{mongodb.Config{}, mongoPipeline{}},
	} {
		if got := (Connection{Source: c.source}).language(); got != c.want {
			t.Errorf("%T: got %T", c.source, got)
		}
	}

	orders := filters.Table{Schema: "sales", Name: "orders"}
	if got := (googleSQL{cfg: cfg}).alsoNamed(orders); len(got) != 1 || got[0] != (filters.Table{Schema: "shop-1.sales", Name: "orders"}) {
		t.Errorf("BigQuery's other names: %v", got)
	}
	r := Reader{Tables: filters.Tables{orders: {}, {Schema: "shop-1.sales", Name: "orders"}: {}}, lang: googleSQL{cfg: cfg}, name: "Shop"}
	if got, err := r.Table("orders"); err != nil || got != orders {
		t.Errorf("a table found by its name alone: %v, %v", got, err)
	}
}
