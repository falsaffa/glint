package images

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"path"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/falsaffa/glint/backend/internal/access"
	"github.com/falsaffa/glint/backend/internal/auth"
)

var (
	// ErrNoBucket means Glint has no image bucket, so documents have no images.
	ErrNoBucket = errors.New("no image bucket")
	// ErrNotFound means there's no such image, or the user can't see it.
	ErrNotFound = errors.New("no such image")
	// ErrDocumentNotFound means there's no such document, or the user can't see it.
	ErrDocumentNotFound = errors.New("no such document")
	// ErrViewOnly means the user can open the document, but not add to it.
	ErrViewOnly = errors.New("can only view the document")
)

// MaxDescription is how many characters an image's description, and its
// file's name, can hold.
const MaxDescription = 1000

// Image is what the Glint database knows about one image. Its bytes are in
// the bucket.
type Image struct {
	ID          string
	DocumentID  string // empty for a copy not yet saved into its document
	ContentType string
	Width       int
	Height      int
	Size        int64
	HasLocation bool
	Description string
	// FileName is its file's name, as Description first made it.
	FileName string
}

// Images keeps the pictures in documents.
type Images struct {
	// Bucket is nil when Glint has none.
	Bucket *Bucket
	pool   *pgxpool.Pool
	// ThroughGlint says whether an Admin chose to have images travel through
	// Glint rather than straight between browsers and the bucket.
	ThroughGlint func(context.Context) (bool, error)
}

func New(pool *pgxpool.Pool, bucket *Bucket, throughGlint func(context.Context) (bool, error)) *Images {
	return &Images{Bucket: bucket, pool: pool, ThroughGlint: throughGlint}
}

// Available says whether documents can have images.
func (i *Images) Available() bool { return i != nil && i.Bucket != nil }

// Description is what an image's description starts as: its file's name,
// without its folder or extension.
func Description(fileName string) string {
	name := path.Base(strings.ReplaceAll(fileName, `\`, "/"))
	if name == "." || name == "/" {
		return ""
	}
	name = strings.TrimSuffix(name, path.Ext(name))
	name = strings.Join(strings.Fields(name), " ")
	if utf8.RuneCountInString(name) > MaxDescription {
		name = string([]rune(name)[:MaxDescription])
	}
	return strings.ToValidUTF8(name, "")
}

// requireDocument checks that the user has at least need on a document.
func requireDocument(ctx context.Context, q access.Querier, documentID string, need access.Level) error {
	if uuid.Validate(documentID) != nil {
		return ErrDocumentNotFound
	}
	var folderID string
	err := q.QueryRow(ctx, `SELECT folder_id FROM documents WHERE id = $1`, documentID).Scan(&folderID)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrDocumentNotFound
	}
	if err != nil {
		return err
	}
	_, _, err = access.RequireItem(ctx, q, auth.CurrentUser(ctx), access.Document, documentID, folderID, need)
	switch {
	case errors.Is(err, access.ErrNotFound):
		return ErrDocumentNotFound
	case errors.Is(err, access.ErrDenied):
		return ErrViewOnly
	}
	return err
}

// Start makes a place for an image in a document the user can edit, and a
// link that sends its bytes straight to the bucket. Finish checks them.
func (i *Images) Start(ctx context.Context, documentID, fileName string) (id, uploadURL string, err error) {
	if !i.Available() {
		return "", "", ErrNoBucket
	}
	if id, err = i.begin(ctx, documentID, fileName); err != nil {
		return "", "", err
	}
	uploadURL, err = i.Bucket.UploadURL(ctx, id)
	return id, uploadURL, err
}

// begin adds an image's row, before its bytes are in the bucket. One that's
// never finished and saved is deleted after a while, as any unsaved upload is.
func (i *Images) begin(ctx context.Context, documentID, fileName string) (string, error) {
	var id string
	err := pgx.BeginFunc(ctx, i.pool, func(tx pgx.Tx) error {
		if err := requireDocument(ctx, tx, documentID, access.Editor); err != nil {
			return err
		}
		return tx.QueryRow(ctx, `
			INSERT INTO document_images (document_id, file_name, description, uploaded_by)
			VALUES ($1, $2, $3, $4) RETURNING id`,
			documentID, Description(fileName), Description(fileName), auth.CurrentUser(ctx).ID).Scan(&id)
	})
	return id, err
}

// Finish checks an image that was sent with Start's link: what it is, its
// size, and whether it says where it was taken. One that isn't an image
// Glint keeps is deleted, with a Refused saying why.
func (i *Images) Finish(ctx context.Context, documentID, id string) (Image, error) {
	if !i.Available() {
		return Image{}, ErrNoBucket
	}
	if uuid.Validate(id) != nil {
		return Image{}, ErrNotFound
	}
	if err := requireDocument(ctx, i.pool, documentID, access.Editor); err != nil {
		return Image{}, err
	}
	var exists bool
	err := i.pool.QueryRow(ctx, `
		SELECT true FROM document_images
		WHERE id = $1 AND document_id = $2 AND uploaded_by = $3 AND content_type IS NULL AND marked_at IS NULL`,
		id, documentID, auth.CurrentUser(ctx).ID).Scan(&exists)
	if errors.Is(err, pgx.ErrNoRows) {
		return Image{}, ErrNotFound
	}
	if err != nil {
		return Image{}, err
	}
	return i.check(ctx, id)
}

// check reads what an image in the bucket is, and keeps it, or deletes it.
func (i *Images) check(ctx context.Context, id string) (Image, error) {
	r, size, err := i.Bucket.reader(ctx, objectName(id))
	if errors.Is(err, ErrNoObject) {
		return Image{}, i.discard(ctx, id, &Refused{"The image didn't arrive. Try again."})
	}
	if err != nil {
		return Image{}, err
	}
	info, err := Sniff(r, size)
	r.Close()
	var refused *Refused
	if errors.As(err, &refused) {
		return Image{}, i.discard(ctx, id, refused)
	}
	if err != nil {
		return Image{}, err
	}
	img := Image{ID: id, ContentType: info.ContentType, Width: info.Width, Height: info.Height, Size: size, HasLocation: info.HasLocation}
	err = i.pool.QueryRow(ctx, `
		UPDATE document_images SET content_type = $2, width = $3, height = $4, size = $5, has_location = $6
		WHERE id = $1 AND marked_at IS NULL
		RETURNING coalesce(document_id::text, ''), description, file_name`,
		id, img.ContentType, img.Width, img.Height, img.Size, img.HasLocation).Scan(&img.DocumentID, &img.Description, &img.FileName)
	if errors.Is(err, pgx.ErrNoRows) {
		return Image{}, ErrNotFound
	}
	return img, err
}

// discard deletes an upload that isn't kept, and returns why.
func (i *Images) discard(ctx context.Context, id string, why error) error {
	// Marked, the cleaning deletes it from the bucket if this can't.
	if _, err := i.pool.Exec(ctx, `UPDATE document_images SET marked_at = now() WHERE id = $1`, id); err != nil {
		return err
	}
	if err := i.Bucket.Remove(ctx, id); err == nil {
		if _, err := i.pool.Exec(ctx, `DELETE FROM document_images WHERE id = $1`, id); err != nil {
			return err
		}
	}
	return why
}

// Upload adds an image to a document the user can edit, streaming it to the
// bucket as it's read, so it's never held whole. size is -1 if it isn't known.
// Its first bytes are checked before anything is sent, and the rest once it's
// all there.
func (i *Images) Upload(ctx context.Context, documentID, fileName string, r io.Reader, size int64) (Image, error) {
	if !i.Available() {
		return Image{}, ErrNoBucket
	}
	buffered := bufio.NewReaderSize(r, KindLength)
	head, err := buffered.Peek(KindLength)
	if err != nil && !errors.Is(err, io.EOF) {
		return Image{}, err
	}
	kind, err := Kind(head)
	if err != nil {
		return Image{}, err
	}
	id, err := i.begin(ctx, documentID, fileName)
	if err != nil {
		return Image{}, err
	}
	if err := i.Bucket.Put(ctx, id, buffered, size, kind); err != nil {
		// What arrived, if anything, is deleted.
		_ = i.discard(context.WithoutCancel(ctx), id, nil)
		return Image{}, fmt.Errorf("send to the image bucket: %w", err)
	}
	return i.check(ctx, id)
}

// Copy copies images into a document, as new images in the bucket, so that
// two documents never share one. It's given each image the document is being
// saved with, and returns the id to save each as. Those already the
// document's, and the user's own copies not yet saved into one, stay as they
// are, the first time each is given. Others are copied, if the user can open
// their document, as is an image given again, such as one pasted twice.
// documentID is empty for a document not made yet: its copies are kept for
// the user, until it's saved with them.
func (i *Images) Copy(ctx context.Context, documentID string, ids []string) ([]string, error) {
	out := slices.Clone(ids)
	if len(ids) == 0 {
		return out, nil
	}
	if i == nil {
		return nil, ErrNoBucket
	}
	user := auth.CurrentUser(ctx)
	seen := map[string]bool{}
	for n, id := range ids {
		if uuid.Validate(id) != nil {
			return nil, ErrNotFound
		}
		var from string
		var uploadedBy *string
		err := i.pool.QueryRow(ctx, `
			SELECT coalesce(document_id::text, ''), uploaded_by::text FROM document_images
			WHERE id = $1 AND content_type IS NOT NULL AND marked_at IS NULL`, id).Scan(&from, &uploadedBy)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrNotFound
		}
		if err != nil {
			return nil, err
		}
		again := seen[id]
		seen[id] = true
		mine := uploadedBy != nil && *uploadedBy == user.ID
		if !again && (from == documentID && documentID != "" || from == "" && mine) {
			continue
		}
		if !i.Available() {
			return nil, ErrNoBucket
		}
		switch {
		case from == "" && !mine:
			return nil, ErrNotFound
		case from != "" && from != documentID:
			if err := requireDocument(ctx, i.pool, from, access.Viewer); err != nil {
				if errors.Is(err, ErrDocumentNotFound) {
					return nil, ErrNotFound
				}
				return nil, err
			}
		}
		var copied string
		err = i.pool.QueryRow(ctx, `
			INSERT INTO document_images (document_id, content_type, width, height, size, has_location, file_name, description, caption, uploaded_by)
			SELECT nullif($2, '')::uuid, content_type, width, height, size, has_location, file_name, description, caption, $3
			FROM document_images WHERE id = $1
			RETURNING id`, id, documentID, user.ID).Scan(&copied)
		if err != nil {
			return nil, err
		}
		if err := i.Bucket.Copy(ctx, id, copied); err != nil {
			_ = i.discard(context.WithoutCancel(ctx), copied, nil)
			if errors.Is(err, ErrNoObject) {
				return nil, ErrNotFound
			}
			return nil, fmt.Errorf("copy in the image bucket: %w", err)
		}
		out[n] = copied
	}
	return out, nil
}

// Get returns an image for someone who can open its document, or who
// uploaded it, for a copy not yet in one. Anyone else gets ErrNotFound.
func (i *Images) Get(ctx context.Context, id string) (Image, error) {
	if uuid.Validate(id) != nil {
		return Image{}, ErrNotFound
	}
	img := Image{ID: id}
	var uploadedBy *string
	err := i.pool.QueryRow(ctx, `
		SELECT coalesce(document_id::text, ''), content_type, width, height, size, has_location, description, file_name, uploaded_by::text
		FROM document_images WHERE id = $1 AND content_type IS NOT NULL AND marked_at IS NULL`, id).Scan(
		&img.DocumentID, &img.ContentType, &img.Width, &img.Height, &img.Size, &img.HasLocation, &img.Description, &img.FileName, &uploadedBy)
	if errors.Is(err, pgx.ErrNoRows) {
		return Image{}, ErrNotFound
	}
	if err != nil {
		return Image{}, err
	}
	if img.DocumentID == "" {
		if uploadedBy == nil || *uploadedBy != auth.CurrentUser(ctx).ID {
			return Image{}, ErrNotFound
		}
		return img, nil
	}
	err = requireDocument(ctx, i.pool, img.DocumentID, access.Viewer)
	if errors.Is(err, ErrDocumentNotFound) {
		return Image{}, ErrNotFound
	}
	return img, err
}

// Usage is how many images there are, and how many bytes they take, saved
// into documents or waiting to be.
func (i *Images) Usage(ctx context.Context) (count, size int64, err error) {
	err = i.pool.QueryRow(ctx, `
		SELECT count(*), coalesce(sum(size), 0)::bigint FROM document_images
		WHERE content_type IS NOT NULL AND marked_at IS NULL`).Scan(&count, &size)
	return count, size, err
}
