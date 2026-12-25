// Package audittest gives tests what saves openings and queries in the audit log.
package audittest

import (
	"context"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/falsaffa/glint/backend/internal/audit"
)

// Writer runs a Writer until the test ends.
func Writer(t *testing.T, pool *pgxpool.Pool) *audit.Writer {
	t.Helper()
	w, err := audit.NewWriter(pool)
	if err != nil {
		t.Fatal(err)
	}
	ctx, stop := context.WithCancel(context.Background())
	stopped := make(chan struct{})
	go func() {
		defer close(stopped)
		w.Run(ctx)
	}()
	t.Cleanup(func() {
		stop()
		<-stopped
	})
	return w
}

// Flush saves everything noted so far.
func Flush(t *testing.T, w *audit.Writer) {
	t.Helper()
	if err := w.Flush(t.Context()); err != nil {
		t.Fatal(err)
	}
}
