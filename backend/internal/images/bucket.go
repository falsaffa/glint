package images

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/url"
	"time"

	"github.com/google/uuid"
	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"
)

// How long signed links last: an upload's long enough for a large file on a
// slow connection, and a load's long enough for a page to fetch its images.
const (
	uploadLinkDuration = 15 * time.Minute
	loadLinkDuration   = 10 * time.Minute
)

// ErrNoObject means the bucket has no such object, such as an image restored
// from a backup older than the bucket's.
var ErrNoObject = errors.New("no such object in the image bucket")

// Bucket is the organization's image bucket. Each image is one object, named
// by its id alone, so the bucket says nothing about whose it is or what's in
// it. Signed links name one object, never the bucket.
type Bucket struct {
	client *minio.Client
	name   string
	origin string
}

// Open connects to the bucket. It doesn't reach it: Check does.
func Open(cfg *Config) (*Bucket, error) {
	client, err := minio.New(cfg.Endpoint.Host, &minio.Options{
		Creds:  credentials.NewStaticV4(cfg.KeyID, cfg.Secret, ""),
		Secure: cfg.Endpoint.Scheme == "https",
		// Given, so signing never has to ask the bucket where it is.
		Region: cfg.Region,
	})
	if err != nil {
		return nil, fmt.Errorf("image bucket: %w", err)
	}
	b := &Bucket{client: client, name: cfg.Bucket}
	// Browsers reach the bucket where its signed links point, which for some
	// services has the bucket in the host name.
	link, err := client.PresignedGetObject(context.Background(), cfg.Bucket, objectName("origin"), time.Minute, nil)
	if err != nil {
		return nil, fmt.Errorf("image bucket: %w", err)
	}
	b.origin = (&url.URL{Scheme: link.Scheme, Host: link.Host}).String()
	return b, nil
}

// Origin is where browsers reach the bucket, such as
// https://images.s3.us-east-1.amazonaws.com, for the Content-Security-Policy.
func (b *Bucket) Origin() string { return b.origin }

func objectName(id string) string { return "images/" + id }

// checkName names the files that checks write, apart from images.
func checkName(id string) string { return "checks/" + id }

// Ping says whether the bucket answers, for health checks.
func (b *Bucket) Ping(ctx context.Context) error {
	ok, err := b.client.BucketExists(ctx, b.name)
	if err != nil {
		return err
	}
	if !ok {
		return fmt.Errorf("the image bucket %q doesn't exist", b.name)
	}
	return nil
}

// Check writes, reads, and deletes a small file, as Glint does with images.
func (b *Bucket) Check(ctx context.Context) error {
	name := checkName(uuid.NewString())
	want := []byte("Glint checks that it can keep images here.")
	if _, err := b.client.PutObject(ctx, b.name, name, bytes.NewReader(want), int64(len(want)), minio.PutObjectOptions{}); err != nil {
		return fmt.Errorf("write: %w", err)
	}
	got, err := b.read(ctx, name, -1)
	if err != nil {
		return fmt.Errorf("read: %w", err)
	}
	if !bytes.Equal(got, want) {
		return errors.New("read back something other than was written")
	}
	if err := b.client.RemoveObject(ctx, b.name, name, minio.RemoveObjectOptions{}); err != nil {
		return fmt.Errorf("delete: %w", err)
	}
	return nil
}

// UploadURL is a link that puts one image's bytes in the bucket.
func (b *Bucket) UploadURL(ctx context.Context, id string) (string, error) {
	return b.uploadURL(ctx, objectName(id))
}

func (b *Bucket) uploadURL(ctx context.Context, name string) (string, error) {
	link, err := b.client.PresignedPutObject(ctx, b.name, name, uploadLinkDuration)
	if err != nil {
		return "", err
	}
	return link.String(), nil
}

// LoadURL is a link that loads one image, which the bucket answers with its
// type and as shown in the page, never as a download.
func (b *Bucket) LoadURL(ctx context.Context, id, contentType string) (string, error) {
	return b.loadURL(ctx, objectName(id), contentType)
}

func (b *Bucket) loadURL(ctx context.Context, name, contentType string) (string, error) {
	params := url.Values{}
	params.Set("response-content-type", contentType)
	params.Set("response-content-disposition", "inline")
	link, err := b.client.PresignedGetObject(ctx, b.name, name, loadLinkDuration, params)
	if err != nil {
		return "", err
	}
	return link.String(), nil
}

// Put streams an image to the bucket. size is -1 when it isn't known.
func (b *Bucket) Put(ctx context.Context, id string, r io.Reader, size int64, contentType string) error {
	_, err := b.client.PutObject(ctx, b.name, objectName(id), r, size, minio.PutObjectOptions{
		ContentType: contentType,
		// Parts of an upload of unknown size are held in memory one at a time.
		PartSize: 16 << 20,
	})
	return err
}

// Open streams an image from the bucket, with its size.
func (b *Bucket) Open(ctx context.Context, id string) (io.ReadCloser, int64, error) {
	obj, err := b.client.GetObject(ctx, b.name, objectName(id), minio.GetObjectOptions{})
	if err != nil {
		return nil, 0, notFound(err)
	}
	info, err := obj.Stat()
	if err != nil {
		obj.Close()
		return nil, 0, notFound(err)
	}
	return obj, info.Size, nil
}

// readerAtCloser reads parts of an object, each with a request of its own.
type readerAtCloser interface {
	io.ReaderAt
	io.Closer
}

// reader opens an object to read in parts, with its size.
func (b *Bucket) reader(ctx context.Context, name string) (readerAtCloser, int64, error) {
	obj, err := b.client.GetObject(ctx, b.name, name, minio.GetObjectOptions{})
	if err != nil {
		return nil, 0, notFound(err)
	}
	info, err := obj.Stat()
	if err != nil {
		obj.Close()
		return nil, 0, notFound(err)
	}
	return obj, info.Size, nil
}

// Size returns an image's size in bytes.
func (b *Bucket) Size(ctx context.Context, id string) (int64, error) {
	info, err := b.client.StatObject(ctx, b.name, objectName(id), minio.StatObjectOptions{})
	if err != nil {
		return 0, notFound(err)
	}
	return info.Size, nil
}

// Head returns the first n bytes of an image, or all of it if it's shorter.
func (b *Bucket) Head(ctx context.Context, id string, n int64) ([]byte, error) {
	return b.read(ctx, objectName(id), n)
}

func (b *Bucket) read(ctx context.Context, name string, n int64) ([]byte, error) {
	opts := minio.GetObjectOptions{}
	if n > 0 {
		if err := opts.SetRange(0, n-1); err != nil {
			return nil, err
		}
	}
	obj, err := b.client.GetObject(ctx, b.name, name, opts)
	if err != nil {
		return nil, notFound(err)
	}
	defer obj.Close()
	data, err := io.ReadAll(obj)
	// An empty object can't be read in part.
	if minio.ToErrorResponse(err).Code == "InvalidRange" {
		return nil, nil
	}
	return data, notFound(err)
}

// Copy copies an image within the bucket, without its bytes passing through Glint.
func (b *Bucket) Copy(ctx context.Context, from, to string) error {
	_, err := b.client.CopyObject(ctx,
		minio.CopyDestOptions{Bucket: b.name, Object: objectName(to)},
		minio.CopySrcOptions{Bucket: b.name, Object: objectName(from)})
	return notFound(err)
}

// Remove deletes an image. One that's already gone is no error.
func (b *Bucket) Remove(ctx context.Context, id string) error {
	return b.remove(ctx, objectName(id))
}

func (b *Bucket) remove(ctx context.Context, name string) error {
	err := b.client.RemoveObject(ctx, b.name, name, minio.RemoveObjectOptions{})
	if errors.Is(notFound(err), ErrNoObject) {
		return nil
	}
	return err
}

func notFound(err error) error {
	if code := minio.ToErrorResponse(err).Code; code == "NoSuchKey" || code == "NotFound" {
		return ErrNoObject
	}
	return err
}
