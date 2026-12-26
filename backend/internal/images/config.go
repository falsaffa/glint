// Package images keeps the pictures in documents, in an S3-compatible bucket
// that the organization provides, and never anywhere else: not in the Glint
// database, nor on Glint's own disk. It's the only package that talks to the
// bucket. Each image is kept exactly as it was uploaded. See
// docs/specs/20261225120216-documents.md.
package images

import (
	"fmt"
	"net/url"
	"strings"
)

// Config says where the image bucket is, from Glint's environment.
type Config struct {
	// Endpoint is the bucket service's address, such as
	// https://s3.us-east-1.amazonaws.com, without the bucket.
	Endpoint *url.URL
	Bucket   string
	Region   string
	KeyID    string
	Secret   string
}

// The settings, each as its environment variable names it.
var settings = []string{
	"GLINT_IMAGE_BUCKET_ENDPOINT",
	"GLINT_IMAGE_BUCKET",
	"GLINT_IMAGE_BUCKET_REGION",
	"GLINT_IMAGE_BUCKET_KEY_ID",
	"GLINT_IMAGE_BUCKET_SECRET",
}

// LoadConfig reads the bucket's settings. With none of them, there's no
// bucket, and it returns nil. With only some, it says which are missing.
func LoadConfig(getenv func(string) string) (*Config, error) {
	var missing []string
	for _, name := range settings {
		if getenv(name) == "" {
			missing = append(missing, name)
		}
	}
	if len(missing) == len(settings) {
		return nil, nil
	}
	if len(missing) > 0 {
		return nil, fmt.Errorf("an image bucket needs all of its settings, and %s isn't set", strings.Join(missing, ", "))
	}
	endpoint, err := url.Parse(getenv("GLINT_IMAGE_BUCKET_ENDPOINT"))
	if err != nil || (endpoint.Scheme != "https" && endpoint.Scheme != "http") || endpoint.Host == "" ||
		strings.Trim(endpoint.Path, "/") != "" || endpoint.RawQuery != "" || endpoint.User != nil {
		return nil, fmt.Errorf("GLINT_IMAGE_BUCKET_ENDPOINT must be the bucket service's http or https address, such as https://s3.us-east-1.amazonaws.com, without the bucket or a path")
	}
	return &Config{
		Endpoint: endpoint,
		Bucket:   getenv("GLINT_IMAGE_BUCKET"),
		Region:   getenv("GLINT_IMAGE_BUCKET_REGION"),
		KeyID:    getenv("GLINT_IMAGE_BUCKET_KEY_ID"),
		Secret:   getenv("GLINT_IMAGE_BUCKET_SECRET"),
	}, nil
}
