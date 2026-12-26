package images

import (
	"context"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/minio/minio-go/v7"
)

const (
	// UnsavedFor is how long an image can wait to be saved into its document
	// before it's deleted, such as one uploaded before Cancel.
	UnsavedFor = 7 * 24 * time.Hour
	// How often marked images are deleted from the bucket, and how often
	// unsaved ones are looked for.
	deleteEvery = time.Minute
	markEvery   = time.Hour
	// Check files are deleted this long after a check, if its page didn't.
	checkFor = time.Hour
	// How many images one round deletes, so a round ends quickly.
	deleteBatch = 200
)

// KeepClean deletes images from the bucket in the background: those marked
// when they were removed from their document or it was deleted, those never
// saved into theirs, and those of context entries that were deleted. A delete
// the bucket refuses is tried again in the next round. The Glint database says
// what's left to do, so nothing is lost in a restart.
func (i *Images) KeepClean(ctx context.Context) {
	if !i.Available() {
		return
	}
	tick := time.NewTicker(deleteEvery)
	defer tick.Stop()
	var marked time.Time
	for {
		if time.Since(marked) >= markEvery {
			if n, err := i.MarkUnsaved(ctx, time.Now().Add(-UnsavedFor)); err != nil && ctx.Err() == nil {
				slog.Error("couldn't look for unsaved images", "error", err)
			} else {
				marked = time.Now()
				if n > 0 {
					slog.Info("marked unsaved images for deleting", "count", n)
				}
			}
			if err := i.removeOldChecks(ctx); err != nil && ctx.Err() == nil {
				slog.Error("couldn't delete old image checks", "error", err)
			}
		}
		if n, err := i.DeleteMarked(ctx); err != nil && ctx.Err() == nil {
			slog.Error("couldn't delete images from the bucket", "error", err)
		} else if n > 0 {
			slog.Info("deleted images from the bucket", "count", n)
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

// MarkUnsaved marks images uploaded before a time that no saved row shows, and
// that no context entry or suggestion has.
func (i *Images) MarkUnsaved(ctx context.Context, before time.Time) (int64, error) {
	var marked int64
	err := pgx.BeginFunc(ctx, i.pool, func(tx pgx.Tx) error {
		// Entries being saved now are waited for, and others wait. See Keep.
		if _, err := tx.Exec(ctx, `LOCK TABLE context_images IN SHARE MODE`); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `
			UPDATE document_images SET marked_at = now()
			WHERE block_id IS NULL AND marked_at IS NULL AND uploaded_at < $1
				AND NOT EXISTS (SELECT FROM context_images c WHERE c.image_id = document_images.id)`, before)
		marked = tag.RowsAffected()
		return err
	})
	return marked, err
}

// DeleteMarked deletes marked images from the bucket, and then their rows.
// It stops at the first the bucket refuses, as the bucket is likely down.
func (i *Images) DeleteMarked(ctx context.Context) (int, error) {
	if !i.Available() {
		return 0, ErrNoBucket
	}
	deleted := 0
	for {
		rows, err := i.pool.Query(ctx, `SELECT id FROM document_images WHERE marked_at IS NOT NULL ORDER BY marked_at LIMIT $1`, deleteBatch)
		if err != nil {
			return deleted, err
		}
		ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			return deleted, err
		}
		for _, id := range ids {
			if err := i.Bucket.Remove(ctx, id); err != nil {
				return deleted, err
			}
			if _, err := i.pool.Exec(ctx, `DELETE FROM document_images WHERE id = $1 AND marked_at IS NOT NULL`, id); err != nil {
				return deleted, err
			}
			deleted++
		}
		if len(ids) < deleteBatch {
			return deleted, nil
		}
	}
}

// removeOldChecks deletes the files of checks whose page went away before
// finishing them.
func (i *Images) removeOldChecks(ctx context.Context) error {
	b := i.Bucket
	for obj := range b.client.ListObjects(ctx, b.name, minio.ListObjectsOptions{Prefix: checkName("")}) {
		if obj.Err != nil {
			return obj.Err
		}
		if time.Since(obj.LastModified) < checkFor {
			continue
		}
		if err := b.remove(ctx, obj.Key); err != nil {
			return err
		}
	}
	return nil
}
