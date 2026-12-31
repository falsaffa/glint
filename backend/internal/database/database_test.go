package database_test

import (
	"slices"
	"strings"
	"sync"
	"testing"
	"testing/fstest"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"

	"github.com/falsaffa/glint/backend/internal/auth"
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

// Rather than stop partway through the migrations, with some of them applied.
func TestMigrateRefusesAnOldPostgres(t *testing.T) {
	pool, err := database.Open(t.Context(), testdb.NewSource(t), "")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()

	if _, err := database.Migrate(t.Context(), pool, migrations.FS); err == nil || !strings.Contains(err.Error(), "Postgres 10, and Glint needs Postgres 15 or newer") {
		t.Fatalf("got %v", err)
	}
	var tables int
	if err := pool.QueryRow(t.Context(), "SELECT count(*) FROM pg_tables WHERE schemaname = 'public'").Scan(&tables); err != nil || tables != 0 {
		t.Fatalf("it made %d tables: %v", tables, err)
	}
}

// A migration from a branch that merged second can sort before one a database
// already has. It still runs.
func TestMigrateAppliesOutOfOrder(t *testing.T) {
	pool, err := database.Open(t.Context(), testdb.New(t), "")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()

	sql := func(table string) *fstest.MapFile {
		return &fstest.MapFile{Data: []byte("-- +goose Up\nCREATE TABLE " + table + " (id int);\n")}
	}
	files := fstest.MapFS{
		"00001_first.sql":              sql("first"),
		"20261222120000_from_main.sql": sql("from_main"),
	}
	if n, err := database.Migrate(t.Context(), pool, files); err != nil || n != 2 {
		t.Fatalf("ran %d: %v", n, err)
	}
	files["20261222090000_from_a_branch.sql"] = sql("from_a_branch")
	if n, err := database.Migrate(t.Context(), pool, files); err != nil || n != 1 {
		t.Fatalf("ran %d: %v", n, err)
	}
	if _, err := pool.Exec(t.Context(), "SELECT * FROM from_a_branch"); err != nil {
		t.Fatal(err)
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

// The dashboard grid went from 16 columns to 32: charts saved before keep their shape and place.
func TestDashboardGridDoublesPlaces(t *testing.T) {
	ctx := t.Context()
	pool, err := database.Open(ctx, testdb.New(t), "")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	db := stdlib.OpenDBFromPool(pool)
	defer db.Close()
	provider, err := goose.NewProvider(goose.DialectPostgres, db, migrations.FS)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := provider.UpTo(ctx, 8); err != nil {
		t.Fatal(err)
	}
	_, err = pool.Exec(ctx, `
		WITH f AS (INSERT INTO folders (name) VALUES ('Finance') RETURNING id),
		     d AS (INSERT INTO dashboards (folder_id, name) SELECT id, 'Sales' FROM f RETURNING id)
		INSERT INTO dashboard_charts (id, dashboard_id, position, title, sql, config, grid_column, grid_row, width, height)
		SELECT gen_random_uuid(), id, 0, 'Revenue', 'SELECT 1', '{}', 8, 3, 8, 6 FROM d`)
	if err != nil {
		t.Fatal(err)
	}
	place := func() [4]int {
		var p [4]int
		if err := pool.QueryRow(ctx, `SELECT grid_column, grid_row, width, height FROM dashboard_charts`).
			Scan(&p[0], &p[1], &p[2], &p[3]); err != nil {
			t.Fatal(err)
		}
		return p
	}

	if _, err := provider.UpTo(ctx, 9); err != nil {
		t.Fatal(err)
	}
	if got := place(); got != [4]int{16, 6, 16, 12} {
		t.Fatalf("after going to 32 columns: %v", got)
	}
	if _, err := provider.DownTo(ctx, 8); err != nil {
		t.Fatal(err)
	}
	if got := place(); got != [4]int{8, 3, 8, 6} {
		t.Fatalf("after going back to 16 columns: %v", got)
	}
}

// On an existing install, the first user becomes the Admin and everyone else an
// Editor, so nobody loses what they could do.
func TestExistingUsersGetRoles(t *testing.T) {
	ctx := t.Context()
	pool, err := database.Open(ctx, testdb.New(t), "")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	db := stdlib.OpenDBFromPool(pool)
	defer db.Close()
	provider, err := goose.NewProvider(goose.DialectPostgres, db, migrations.FS)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := provider.UpTo(ctx, 10); err != nil {
		t.Fatal(err)
	}
	_, err = pool.Exec(ctx, `
		INSERT INTO users (provider, subject, email, name, created_at) VALUES
			('pocketid', 'b', 'ben@example.com', 'Ben', now() - interval '1 day'),
			('pocketid', 'a', 'ada@example.com', 'Ada', now() - interval '2 days'),
			('pocketid', 'c', 'cy@example.com', 'Cy', now())`)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := provider.Up(ctx); err != nil {
		t.Fatal(err)
	}
	rows, err := pool.Query(ctx, `SELECT name || ':' || role FROM users ORDER BY name`)
	if err != nil {
		t.Fatal(err)
	}
	got, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"Ada:admin", "Ben:editor", "Cy:editor"}; !slices.Equal(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
}

func TestExistingFoldersKeepTheirAccess(t *testing.T) {
	ctx := t.Context()
	pool, err := database.Open(ctx, testdb.New(t), "")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	db := stdlib.OpenDBFromPool(pool)
	defer db.Close()
	provider, err := goose.NewProvider(goose.DialectPostgres, db, migrations.FS)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := provider.UpTo(ctx, 12); err != nil {
		t.Fatal(err)
	}
	_, err = pool.Exec(ctx, `
		INSERT INTO users (id, provider, subject, email, name, role) VALUES
			('00000000-0000-0000-0000-00000000000a', 'pocketid', 'a', 'ada@example.com', 'Ada', 'admin');
		INSERT INTO folders (id, name, parent_id, owner_id, my_folder, created_by) VALUES
			('00000000-0000-0000-0000-000000000001', 'Finance', NULL, NULL, false, '00000000-0000-0000-0000-00000000000a'),
			('00000000-0000-0000-0000-000000000002', 'Payroll', '00000000-0000-0000-0000-000000000001', NULL, false, NULL),
			('00000000-0000-0000-0000-000000000003', 'My Folder', NULL, '00000000-0000-0000-0000-00000000000a', true, '00000000-0000-0000-0000-00000000000a')`)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := provider.Up(ctx); err != nil {
		t.Fatal(err)
	}
	rows, err := pool.Query(ctx, `
		SELECT f.name || ':' || coalesce(u.name, gr.name) || ':' || g.level
		FROM folder_grants g JOIN folders f ON f.id = g.folder_id
		LEFT JOIN users u ON u.id = g.user_id LEFT JOIN groups gr ON gr.id = g.group_id
		ORDER BY 1`)
	if err != nil {
		t.Fatal(err)
	}
	got, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	// Everyone edits the top folder and so what's in it, its creator is its
	// Admin, and My Folder stays its owner's alone.
	if want := []string{"Finance:Ada:3", "Finance:Everyone:2"}; !slices.Equal(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
}

func TestExistingConnectionsStayQueryable(t *testing.T) {
	ctx := t.Context()
	pool, err := database.Open(ctx, testdb.New(t), "")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	db := stdlib.OpenDBFromPool(pool)
	defer db.Close()
	provider, err := goose.NewProvider(goose.DialectPostgres, db, migrations.FS)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := provider.UpTo(ctx, 13); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO connections (id, name, host, port, database_name, username, password_encrypted, ssl_mode)
		VALUES (gen_random_uuid(), 'Shop', 'db', 5432, 'shop', 'reader', '\x00', 'disable')`); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.Up(ctx); err != nil {
		t.Fatal(err)
	}
	var who string
	if err := pool.QueryRow(ctx, `
		SELECT c.name || ':' || g.name FROM connection_grants cg
		JOIN connections c ON c.id = cg.connection_id JOIN groups g ON g.id = cg.group_id`).Scan(&who); err != nil {
		t.Fatal(err)
	}
	if who != "Shop:Everyone" {
		t.Fatalf("got %s", who)
	}
}

func TestExistingUsersKeepTheirIdentities(t *testing.T) {
	ctx := t.Context()
	pool, err := database.Open(ctx, testdb.New(t), "")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	db := stdlib.OpenDBFromPool(pool)
	defer db.Close()
	provider, err := goose.NewProvider(goose.DialectPostgres, db, migrations.FS)
	if err != nil {
		t.Fatal(err)
	}
	// The migration before passkeys.
	if _, err := provider.UpTo(ctx, 20261223083526); err != nil {
		t.Fatal(err)
	}
	_, err = pool.Exec(ctx, `
		INSERT INTO users (provider, subject, email, name, role) VALUES
			('pocketid', 'a', 'ada@example.com', 'Ada', 'admin'),
			('pocketid', 'b', 'ben@example.com', 'Ben', 'editor')`)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := provider.Up(ctx); err != nil {
		t.Fatal(err)
	}
	identities := func() []string {
		t.Helper()
		rows, err := pool.Query(ctx, `
			SELECT users.name || ':' || identities.issuer || ':' || identities.subject || ':' || identities.email
			FROM identities JOIN users ON users.id = identities.user_id ORDER BY users.name`)
		if err != nil {
			t.Fatal(err)
		}
		got, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			t.Fatal(err)
		}
		return got
	}
	if got, want := identities(), []string{"Ada:pocketid:a:ada@example.com", "Ben:pocketid:b:ben@example.com"}; !slices.Equal(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}

	// On startup, Glint gives them the identity provider's issuer, so when
	// that's the same PocketID, they sign in as before.
	store := auth.NewStore(pool)
	if err := store.AdoptIssuer(ctx, "pocketid", "https://id.example.com"); err != nil {
		t.Fatal(err)
	}
	if got, want := identities(), []string{"Ada:https://id.example.com:a:ada@example.com", "Ben:https://id.example.com:b:ben@example.com"}; !slices.Equal(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
	if _, err := store.SignIn(ctx, auth.Identity{Issuer: "https://id.example.com", Subject: "a", Email: "ada@example.com", Name: "Ada"}); err != nil {
		t.Fatal(err)
	}
}
