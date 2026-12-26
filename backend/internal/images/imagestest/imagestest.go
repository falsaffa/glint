// Package imagestest gives each test an image bucket of its own, on the
// S3-compatible server that `make test` starts.
package imagestest

import (
	"context"
	"crypto/rand"
	"net/url"
	"os"
	"strings"
	"testing"

	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"

	"github.com/falsaffa/glint/backend/internal/images"
)

// The test server's made-up key, from compose.yaml. It holds nothing real.
const (
	defaultEndpoint = "http://localhost:1243"
	keyID           = "glint-test"
	secret          = "only-for-tests"
	region          = "us-east-1"
)

// Config returns the settings of an empty bucket, which is deleted with what
// it holds when the test ends.
func Config(t *testing.T) *images.Config {
	t.Helper()
	endpoint := os.Getenv("GLINT_TEST_IMAGE_BUCKET_ENDPOINT")
	if endpoint == "" {
		endpoint = defaultEndpoint
	}
	address, err := url.Parse(endpoint)
	if err != nil {
		t.Fatal(err)
	}
	client, err := minio.New(address.Host, &minio.Options{Creds: credentials.NewStaticV4(keyID, secret, ""), Region: region})
	if err != nil {
		t.Fatal(err)
	}
	name := "test-" + strings.ToLower(rand.Text())
	if err := client.MakeBucket(t.Context(), name, minio.MakeBucketOptions{Region: region}); err != nil {
		t.Fatalf("make a bucket on %s, which `make test` starts: %v", endpoint, err)
	}
	t.Cleanup(func() {
		// The test's own context has ended by now.
		ctx := context.Background()
		for obj := range client.ListObjects(ctx, name, minio.ListObjectsOptions{Recursive: true}) {
			if obj.Err == nil {
				client.RemoveObject(ctx, name, obj.Key, minio.RemoveObjectOptions{})
			}
		}
		client.RemoveBucket(ctx, name)
	})
	return &images.Config{Endpoint: address, Bucket: name, Region: region, KeyID: keyID, Secret: secret}
}

// Bucket opens an empty bucket of the test's own.
func Bucket(t *testing.T) *images.Bucket {
	t.Helper()
	b, err := images.Open(Config(t))
	if err != nil {
		t.Fatal(err)
	}
	return b
}
