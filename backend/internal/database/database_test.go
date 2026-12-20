package database_test

import (
	"sync"
	"testing"

	"github.com/falsaffa/glint/backend/internal/database"
	"github.com/falsaffa/glint/backend/internal/testdb"
	"github.com/falsaffa/glint/backend/migrations"
)

func TestMigrateTwiceMakesNoFurtherChanges(t *testing.T) {
	pool, err := database.Open(t.Context(), testdb.New(t), "")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()

	first, err := database.Migrate(t.Context(), pool, migrations.FS)
	if err != nil {
		t.Fatal(err)
	}
	if first == 0 {
		t.Fatal("expected migrations to run on an empty database")
	}
	second, err := database.Migrate(t.Context(), pool, migrations.FS)
	if err != nil {
		t.Fatal(err)
	}
	if second != 0 {
		t.Fatalf("expected no migrations on the second run, got %d", second)
	}
}

func TestMigrateConcurrently(t *testing.T) {
	url := testdb.New(t)
	var wg sync.WaitGroup
	for range 2 {
		wg.Go(func() {
			pool, err := database.Open(t.Context(), url, "")
			if err != nil {
				t.Error(err)
				return
			}
			defer pool.Close()
			if _, err := database.Migrate(t.Context(), pool, migrations.FS); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
}

func TestPasswordOverridesURL(t *testing.T) {
	if pool, err := database.Open(t.Context(), testdb.New(t), "wrong"); err == nil {
		pool.Close()
		t.Fatal("expected the password argument to override the URL's")
	}
}
